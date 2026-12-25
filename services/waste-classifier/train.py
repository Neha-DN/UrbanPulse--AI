"""
Fine-tunes a genuine pretrained MobileNetV3-Small (ImageNet-1K weights)
on the exact 8 UrbanPulse AI waste classification categories.

Two-stage transfer learning:
  Stage 1: Freeze backbone, train 8-class classifier head with class-weighted loss.
  Stage 2: Unfreeze top feature blocks (features[-4:]) and fine-tune end-to-end
           with a smaller cosine-decayed learning rate.

Saves:
  - models/mobilenetv3_small_waste.pt (state dict + architecture metadata)
  - models/class_labels.json (exact index -> UrbanPulse class label mapping)
  - models/metrics.json (genuine validation & held-out test set metrics)
"""

from __future__ import annotations

import argparse
import json
import random
import time
from collections import Counter
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
from sklearn.metrics import classification_report, confusion_matrix, f1_score
from torch.utils.data import DataLoader
from torchvision import datasets, models, transforms

from labels import DATASET_LICENSE, DATASET_SOURCE, WASTE_MODEL_CLASSES

MODEL_VERSION = "mobilenet_v3_small_urbanpulse_v1.0"


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


class OrderedImageFolder(datasets.ImageFolder):
    """Enforces exact UrbanPulse class ordering regardless of alphabetical folder sorting."""

    def find_classes(self, directory: str) -> tuple[list[str], dict[str, int]]:
        classes = list(WASTE_MODEL_CLASSES)
        for cls in classes:
            if not (Path(directory) / cls).is_dir():
                raise FileNotFoundError(f"Expected class directory missing: {Path(directory) / cls}")
        class_to_idx = {cls: idx for idx, cls in enumerate(classes)}
        return classes, class_to_idx


def build_model(num_classes: int, pretrained: bool = True) -> nn.Module:
    weights = models.MobileNet_V3_Small_Weights.DEFAULT if pretrained else None
    model = models.mobilenet_v3_small(weights=weights)
    in_features = model.classifier[-1].in_features
    model.classifier[-1] = nn.Linear(in_features, num_classes)
    return model


@torch.no_grad()
def evaluate(
    model: nn.Module,
    loader: DataLoader,
    criterion: nn.Module,
    device: torch.device,
) -> tuple[float, float, float, list[int], list[int]]:
    model.eval()
    total_loss = 0.0
    total = 0
    all_targets: list[int] = []
    all_preds: list[int] = []

    for inputs, targets in loader:
        inputs = inputs.to(device)
        targets = targets.to(device)
        outputs = model(inputs)
        loss = criterion(outputs, targets)
        total_loss += float(loss.item()) * inputs.size(0)
        preds = outputs.argmax(dim=1)
        all_targets.extend(targets.cpu().tolist())
        all_preds.extend(preds.cpu().tolist())
        total += inputs.size(0)

    avg_loss = total_loss / max(1, total)
    acc = sum(t == p for t, p in zip(all_targets, all_preds)) / max(1, total)
    macro_f1 = float(f1_score(all_targets, all_preds, average="macro", zero_division=0))
    return avg_loss, acc, macro_f1, all_targets, all_preds


def train_one_epoch(
    model: nn.Module,
    loader: DataLoader,
    criterion: nn.Module,
    optimizer: torch.optim.Optimizer,
    device: torch.device,
) -> tuple[float, float]:
    model.train()
    total_loss = 0.0
    correct = 0
    total = 0
    for inputs, targets in loader:
        inputs = inputs.to(device)
        targets = targets.to(device)
        optimizer.zero_grad(set_to_none=True)
        outputs = model(inputs)
        loss = criterion(outputs, targets)
        loss.backward()
        optimizer.step()

        total_loss += float(loss.item()) * inputs.size(0)
        correct += int((outputs.argmax(dim=1) == targets).sum().item())
        total += inputs.size(0)

    return total_loss / max(1, total), correct / max(1, total)


def main() -> None:
    parser = argparse.ArgumentParser(description="Fine-tune MobileNetV3-Small on 8 UrbanPulse waste classes")
    parser.add_argument("--data-dir", type=str, default="/tmp/urbanpulse_datasets/waste_8class")
    parser.add_argument("--out-dir", type=str, default="services/waste-classifier/models")
    parser.add_argument("--head-epochs", type=int, default=3)
    parser.add_argument("--finetune-epochs", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--head-lr", type=float, default=1.5e-3)
    parser.add_argument("--finetune-lr", type=float, default=2.5e-4)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    set_seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.set_num_threads(max(1, min(4, torch.get_num_threads())))
    print(f"Training MobileNetV3-Small on device={device} (threads={torch.get_num_threads()})")

    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    mean = [0.485, 0.456, 0.406]
    std = [0.229, 0.224, 0.225]

    train_tf = transforms.Compose([
        transforms.RandomResizedCrop(224, scale=(0.72, 1.0)),
        transforms.RandomHorizontalFlip(),
        transforms.RandomRotation(12),
        transforms.ColorJitter(brightness=0.18, contrast=0.18, saturation=0.15),
        transforms.ToTensor(),
        transforms.Normalize(mean, std),
    ])
    eval_tf = transforms.Compose([
        transforms.Resize(256),
        transforms.CenterCrop(224),
        transforms.ToTensor(),
        transforms.Normalize(mean, std),
    ])

    train_ds = OrderedImageFolder(str(data_dir / "train"), transform=train_tf)
    val_ds = OrderedImageFolder(str(data_dir / "val"), transform=eval_tf)
    test_ds = OrderedImageFolder(str(data_dir / "test"), transform=eval_tf)

    print(
        f"Dataset sizes: train={len(train_ds)}, val={len(val_ds)}, test={len(test_ds)} "
        f"across {len(WASTE_MODEL_CLASSES)} classes."
    )

    # Balanced class weights to prevent majority classes from dominating
    class_counts = Counter(train_ds.targets)
    weights_list = [
        len(train_ds) / (len(WASTE_MODEL_CLASSES) * max(1, class_counts[i]))
        for i in range(len(WASTE_MODEL_CLASSES))
    ]
    class_weights = torch.tensor(weights_list, dtype=torch.float32, device=device)

    train_loader = DataLoader(train_ds, batch_size=args.batch_size, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_ds, batch_size=args.batch_size, shuffle=False, num_workers=0)
    test_loader = DataLoader(test_ds, batch_size=args.batch_size, shuffle=False, num_workers=0)

    model = build_model(len(WASTE_MODEL_CLASSES), pretrained=True).to(device)
    criterion = nn.CrossEntropyLoss(weight=class_weights, label_smoothing=0.05)

    history: list[dict[str, float | int | str]] = []
    best_val_f1 = -1.0
    best_state: dict[str, torch.Tensor] | None = None
    best_epoch_info: dict[str, float | int | str] = {}
    start_time = time.time()

    # Stage 1: Frozen backbone, train classifier head
    for param in model.features.parameters():
        param.requires_grad = False
    for param in model.classifier.parameters():
        param.requires_grad = True

    head_opt = torch.optim.AdamW(model.classifier.parameters(), lr=args.head_lr, weight_decay=1e-4)
    for epoch in range(1, args.head_epochs + 1):
        t0 = time.time()
        tr_loss, tr_acc = train_one_epoch(model, train_loader, criterion, head_opt, device)
        va_loss, va_acc, va_f1, _, _ = evaluate(model, val_loader, criterion, device)
        dt = time.time() - t0
        rec = {
            "stage": "head",
            "epoch": epoch,
            "train_loss": round(tr_loss, 4),
            "train_acc": round(tr_acc, 4),
            "val_loss": round(va_loss, 4),
            "val_acc": round(va_acc, 4),
            "val_macro_f1": round(va_f1, 4),
            "seconds": round(dt, 1),
        }
        history.append(rec)
        print(
            f"[head {epoch}/{args.head_epochs}] tr_loss={tr_loss:.4f} tr_acc={tr_acc:.4f} | "
            f"va_loss={va_loss:.4f} va_acc={va_acc:.4f} va_f1={va_f1:.4f} ({dt:.1f}s)"
        )
        if va_f1 > best_val_f1:
            best_val_f1 = va_f1
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
            best_epoch_info = rec

    # Stage 2: Fine-tune top inverted residual blocks + classifier
    for idx in range(max(0, len(model.features) - 4), len(model.features)):
        for param in model.features[idx].parameters():
            param.requires_grad = True

    trainable_params = [p for p in model.parameters() if p.requires_grad]
    ft_opt = torch.optim.AdamW(trainable_params, lr=args.finetune_lr, weight_decay=1e-4)
    ft_sched = torch.optim.lr_scheduler.CosineAnnealingLR(ft_opt, T_max=max(1, args.finetune_epochs))

    for epoch in range(1, args.finetune_epochs + 1):
        t0 = time.time()
        tr_loss, tr_acc = train_one_epoch(model, train_loader, criterion, ft_opt, device)
        ft_sched.step()
        va_loss, va_acc, va_f1, _, _ = evaluate(model, val_loader, criterion, device)
        dt = time.time() - t0
        rec = {
            "stage": "finetune",
            "epoch": epoch,
            "train_loss": round(tr_loss, 4),
            "train_acc": round(tr_acc, 4),
            "val_loss": round(va_loss, 4),
            "val_acc": round(va_acc, 4),
            "val_macro_f1": round(va_f1, 4),
            "seconds": round(dt, 1),
        }
        history.append(rec)
        print(
            f"[ft   {epoch}/{args.finetune_epochs}] tr_loss={tr_loss:.4f} tr_acc={tr_acc:.4f} | "
            f"va_loss={va_loss:.4f} va_acc={va_acc:.4f} va_f1={va_f1:.4f} ({dt:.1f}s)"
        )
        if va_f1 > best_val_f1:
            best_val_f1 = va_f1
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
            best_epoch_info = rec

    assert best_state is not None
    model.load_state_dict(best_state)

    # Final unbiased evaluation on held-out TEST set
    test_loss, test_acc, test_macro_f1, test_targets, test_preds = evaluate(
        model, test_loader, criterion, device
    )
    cls_report = classification_report(
        test_targets,
        test_preds,
        labels=list(range(len(WASTE_MODEL_CLASSES))),
        target_names=WASTE_MODEL_CLASSES,
        output_dict=True,
        zero_division=0,
    )
    cm = confusion_matrix(
        test_targets, test_preds, labels=list(range(len(WASTE_MODEL_CLASSES)))
    ).tolist()

    total_seconds = round(time.time() - start_time, 1)
    print(f"\n=== HELD-OUT TEST SET RESULTS ({total_seconds}s total) ===")
    print(f"Test Loss: {test_loss:.4f} | Test Accuracy: {test_acc:.4f} | Test Macro F1: {test_macro_f1:.4f}")
    for cls in WASTE_MODEL_CLASSES:
        r = cls_report[cls]
        print(
            f"  {cls:10s} | P={r['precision']:.3f} R={r['recall']:.3f} F1={r['f1-score']:.3f} (n={int(r['support'])})"
        )

    # Save checkpoint, class label mapping, and genuine metrics
    ckpt_path = out_dir / "mobilenetv3_small_waste.pt"
    torch.save(
        {
            "architecture": "mobilenet_v3_small",
            "model_version": MODEL_VERSION,
            "num_classes": len(WASTE_MODEL_CLASSES),
            "classes": WASTE_MODEL_CLASSES,
            "input_size": 224,
            "normalize_mean": mean,
            "normalize_std": std,
            "pretrained_source": "torchvision MobileNet_V3_Small_Weights.DEFAULT (ImageNet-1K)",
            "dataset_source": DATASET_SOURCE,
            "dataset_license": DATASET_LICENSE,
            "state_dict": best_state,
            "best_val_macro_f1": round(best_val_f1, 4),
            "test_accuracy": round(test_acc, 4),
            "test_macro_f1": round(test_macro_f1, 4),
        },
        ckpt_path,
    )

    labels_path = out_dir / "class_labels.json"
    labels_path.write_text(
        json.dumps(
            {
                "model_name": "MobileNetV3-Small",
                "model_version": MODEL_VERSION,
                "num_classes": len(WASTE_MODEL_CLASSES),
                "classes": WASTE_MODEL_CLASSES,
                "index_to_label": {str(i): c for i, c in enumerate(WASTE_MODEL_CLASSES)},
                "manual_other_excluded": True,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    manifest_data = None
    manifest_file = data_dir / "manifest.json"
    if manifest_file.exists():
        manifest_data = json.loads(manifest_file.read_text(encoding="utf-8"))

    metrics_payload = {
        "model_name": "MobileNetV3-Small",
        "model_version": MODEL_VERSION,
        "architecture": "torchvision.models.mobilenet_v3_small",
        "pretrained_weights": "MobileNet_V3_Small_Weights.DEFAULT (ImageNet-1K)",
        "dataset_source": DATASET_SOURCE,
        "dataset_license": DATASET_LICENSE,
        "dataset_url": "https://huggingface.co/datasets/NeoAivara/Waste_Classification_data",
        "device": str(device),
        "training_seconds": total_seconds,
        "hyperparameters": {
            "head_epochs": args.head_epochs,
            "finetune_epochs": args.finetune_epochs,
            "batch_size": args.batch_size,
            "head_lr": args.head_lr,
            "finetune_lr": args.finetune_lr,
            "seed": args.seed,
            "label_smoothing": 0.05,
        },
        "dataset_splits": {
            "train": len(train_ds),
            "val": len(val_ds),
            "test": len(test_ds),
        },
        "dataset_manifest": manifest_data,
        "best_validation_epoch": best_epoch_info,
        "test_metrics": {
            "loss": round(test_loss, 4),
            "accuracy": round(test_acc, 4),
            "macro_f1": round(test_macro_f1, 4),
            "per_class": {
                cls: {
                    "precision": round(cls_report[cls]["precision"], 4),
                    "recall": round(cls_report[cls]["recall"], 4),
                    "f1_score": round(cls_report[cls]["f1-score"], 4),
                    "support": int(cls_report[cls]["support"]),
                }
                for cls in WASTE_MODEL_CLASSES
            },
            "confusion_matrix": cm,
        },
        "history": history,
    }
    metrics_path = out_dir / "metrics.json"
    metrics_path.write_text(json.dumps(metrics_payload, indent=2), encoding="utf-8")
    print(f"\nSaved checkpoint: {ckpt_path} ({ckpt_path.stat().st_size / (1024 * 1024):.2f} MB)")
    print(f"Saved labels:     {labels_path}")
    print(f"Saved metrics:    {metrics_path}")


if __name__ == "__main__":
    main()
