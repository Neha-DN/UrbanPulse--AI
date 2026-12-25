"""
Prepares the Apache-2.0 NeoAivara/Waste_Classification_data parquet dataset
into a stratified train / val / test ImageFolder directory with the exact
8 UrbanPulse AI waste classes (strictly excluding manual OTHER).

Deduplicates images by SHA-256 before splitting to prevent train/val/test leakage.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import random
import shutil
from collections import Counter, defaultdict
from pathlib import Path

import pyarrow.parquet as pq
from PIL import Image, UnidentifiedImageError

from labels import (
    DATASET_LABEL_TO_URBANPULSE,
    DATASET_LICENSE,
    DATASET_SOURCE,
    WASTE_MODEL_CLASSES,
)

DEFAULT_PARQUET_URL = (
    "https://huggingface.co/datasets/NeoAivara/Waste_Classification_data/resolve/main/data/train-00000-of-00001.parquet"
)


def download_parquet(dest: Path, url: str) -> None:
    import requests

    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading dataset parquet from {url} ...")
    with requests.get(url, stream=True, timeout=120) as resp:
        resp.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in resp.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    f.write(chunk)
    print(f"Saved parquet to {dest} ({dest.stat().st_size / (1024 * 1024):.1f} MB)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare 8-class UrbanPulse waste dataset")
    parser.add_argument("--parquet", type=str, default="/tmp/urbanpulse_datasets/waste_train.parquet")
    parser.add_argument("--out-dir", type=str, default="/tmp/urbanpulse_datasets/waste_8class")
    parser.add_argument("--max-per-class", type=int, default=650, help="0 = use all images per class")
    parser.add_argument("--train-ratio", type=float, default=0.70)
    parser.add_argument("--val-ratio", type=float, default=0.15)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()

    parquet_path = Path(args.parquet)
    out_dir = Path(args.out_dir)

    if not parquet_path.exists():
        if args.download:
            download_parquet(parquet_path, DEFAULT_PARQUET_URL)
        else:
            raise FileNotFoundError(
                f"Parquet file not found at {parquet_path}. Re-run with --download or supply --parquet."
            )

    pf = pq.ParquetFile(parquet_path)
    meta = pf.schema_arrow.metadata or {}
    if b"huggingface" not in meta:
        raise ValueError("Missing HuggingFace ClassLabel metadata in parquet file.")
    hf_meta = json.loads(meta[b"huggingface"].decode("utf-8"))
    raw_names: list[str] = hf_meta["info"]["features"]["label"]["names"]
    print(f"Source dataset rows={pf.metadata.num_rows}, raw classes ({len(raw_names)}): {raw_names}")

    # Pass 1: Read table metadata + validate bytes + deduplicate by SHA-256
    table = pq.read_table(parquet_path)
    images_col = table["image"]
    labels_col = table["label"]

    seen_hashes: set[str] = set()
    by_class: dict[str, list[tuple[int, str, str]]] = defaultdict(list)
    raw_counts: Counter[str] = Counter()
    skipped_corrupt = 0
    skipped_duplicate = 0
    skipped_unmapped = 0

    for idx in range(len(labels_col)):
        label_idx = int(labels_col[idx].as_py())
        raw_label = raw_names[label_idx]
        target_class = DATASET_LABEL_TO_URBANPULSE.get(raw_label)
        if target_class is None:
            skipped_unmapped += 1
            continue

        img_struct = images_col[idx].as_py()
        img_bytes = img_struct.get("bytes") if isinstance(img_struct, dict) else None
        if not img_bytes:
            skipped_corrupt += 1
            continue

        digest = hashlib.sha256(img_bytes).hexdigest()
        if digest in seen_hashes:
            skipped_duplicate += 1
            continue

        try:
            with Image.open(io.BytesIO(img_bytes)) as im:
                im.verify()
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
            skipped_corrupt += 1
            continue

        seen_hashes.add(digest)
        raw_counts[raw_label] += 1
        by_class[target_class].append((idx, digest, raw_label))

    missing_classes = [c for c in WASTE_MODEL_CLASSES if len(by_class[c]) == 0]
    if missing_classes:
        raise RuntimeError(f"Dataset is missing required UrbanPulse classes: {missing_classes}")

    rng = random.Random(args.seed)
    if out_dir.exists():
        shutil.rmtree(out_dir)

    for split in ("train", "val", "test"):
        for cls in WASTE_MODEL_CLASSES:
            (out_dir / split / cls).mkdir(parents=True, exist_ok=True)

    split_counts: dict[str, dict[str, int]] = {"train": {}, "val": {}, "test": {}}
    total_available: dict[str, int] = {}

    for cls in WASTE_MODEL_CLASSES:
        items = by_class[cls]
        total_available[cls] = len(items)
        rng.shuffle(items)
        if args.max_per_class and args.max_per_class > 0:
            items = items[: args.max_per_class]

        n = len(items)
        n_train = max(1, int(round(n * args.train_ratio)))
        n_val = max(1, int(round(n * args.val_ratio)))
        if n_train + n_val >= n:
            n_val = max(1, n - n_train - 1)
        train_items = items[:n_train]
        val_items = items[n_train : n_train + n_val]
        test_items = items[n_train + n_val :]

        split_counts["train"][cls] = len(train_items)
        split_counts["val"][cls] = len(val_items)
        split_counts["test"][cls] = len(test_items)

        for split_name, split_list in (("train", train_items), ("val", val_items), ("test", test_items)):
            for row_idx, digest, raw_lbl in split_list:
                img_bytes = images_col[row_idx].as_py()["bytes"]
                with Image.open(io.BytesIO(img_bytes)) as im:
                    rgb = im.convert("RGB")
                    # Preserve aspect ratio while capping max side to 384px for fast CPU training
                    rgb.thumbnail((384, 384), Image.Resampling.BILINEAR)
                    out_file = out_dir / split_name / cls / f"{raw_lbl}_{digest[:12]}.jpg"
                    rgb.save(out_file, format="JPEG", quality=92)

    manifest = {
        "dataset_source": DATASET_SOURCE,
        "dataset_license": DATASET_LICENSE,
        "dataset_url": "https://huggingface.co/datasets/NeoAivara/Waste_Classification_data",
        "source_rows": pf.metadata.num_rows,
        "skipped_corrupt": skipped_corrupt,
        "skipped_duplicate": skipped_duplicate,
        "skipped_unmapped": skipped_unmapped,
        "seed": args.seed,
        "max_per_class": args.max_per_class,
        "classes": WASTE_MODEL_CLASSES,
        "raw_to_urbanpulse_mapping": DATASET_LABEL_TO_URBANPULSE,
        "raw_unique_counts": dict(sorted(raw_counts.items())),
        "total_unique_available_per_class": total_available,
        "split_counts": split_counts,
        "total_selected": {
            split: sum(split_counts[split].values()) for split in ("train", "val", "test")
        },
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"\nPrepared 8-class dataset in {out_dir}")
    print(json.dumps(manifest["total_selected"], indent=2))
    print("Per-class split counts:")
    for cls in WASTE_MODEL_CLASSES:
        print(
            f"  {cls:10s} | avail={total_available[cls]:4d} | "
            f"train={split_counts['train'][cls]:3d} val={split_counts['val'][cls]:3d} test={split_counts['test'][cls]:3d}"
        )


if __name__ == "__main__":
    main()
