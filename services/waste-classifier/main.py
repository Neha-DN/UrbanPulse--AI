"""
UrbanPulse AI — MobileNetV3-Small 8-Class Waste Classification Inference Service

Loads a genuinely fine-tuned MobileNetV3-Small PyTorch checkpoint and exact
8-class label mapping. If the checkpoint is missing or fails validation,
reports MODEL_NOT_AVAILABLE honestly and never fabricates predictions.
"""

from __future__ import annotations

import io
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Optional

import torch
import torch.nn as nn
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from torchvision import models, transforms

from labels import WASTE_MODEL_CLASSES

logging.basicConfig(level=logging.INFO, format="[waste-classifier] %(levelname)s %(message)s")
logger = logging.getLogger("waste-classifier")

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_CHECKPOINT = BASE_DIR / "models" / "mobilenetv3_small_waste.pt"
DEFAULT_LABELS = BASE_DIR / "models" / "class_labels.json"
DEFAULT_METRICS = BASE_DIR / "models" / "metrics.json"

CHECKPOINT_PATH = Path(os.getenv("WASTE_CLASSIFIER_CHECKPOINT_PATH") or str(DEFAULT_CHECKPOINT))
LABELS_PATH = Path(os.getenv("WASTE_CLASSIFIER_LABELS_PATH") or str(DEFAULT_LABELS))
METRICS_PATH = Path(os.getenv("WASTE_CLASSIFIER_METRICS_PATH") or str(DEFAULT_METRICS))
CONFIDENCE_THRESHOLD = float(os.getenv("WASTE_CLASSIFIER_CONFIDENCE_THRESHOLD", "0.55"))
MAX_UPLOAD_BYTES = int(os.getenv("WASTE_MAX_BYTES", str(8 * 1024 * 1024)))
ALLOWED_PIL_FORMATS = {"JPEG", "PNG", "WEBP"}

MODEL_NAME = "MobileNetV3-Small"

app = FastAPI(title="UrbanPulse AI — MobileNetV3-Small Waste Classifier", version="1.0.0")


class LoadedClassifierState:
    def __init__(self) -> None:
        self.ready: bool = False
        self.model: Optional[nn.Module] = None
        self.classes: list[str] = list(WASTE_MODEL_CLASSES)
        self.model_version: str = "unloaded"
        self.input_size: int = 224
        self.transform: Optional[transforms.Compose] = None
        self.metrics_summary: Optional[dict[str, Any]] = None
        self.load_error: Optional[str] = None
        self.device = torch.device("cpu")

    def load(self) -> None:
        self.ready = False
        self.model = None
        self.load_error = None

        if not CHECKPOINT_PATH.is_file():
            self.load_error = (
                f"Trained checkpoint not found at {CHECKPOINT_PATH}. "
                "Run services/waste-classifier/train.py first."
            )
            logger.warning(self.load_error)
            return

        try:
            # Verify exact class label mapping
            if LABELS_PATH.is_file():
                label_data = json.loads(LABELS_PATH.read_text(encoding="utf-8"))
                file_classes = label_data.get("classes")
                if file_classes != WASTE_MODEL_CLASSES:
                    self.load_error = (
                        f"Class label mapping mismatch in {LABELS_PATH}. "
                        f"Expected {WASTE_MODEL_CLASSES}, got {file_classes}."
                    )
                    logger.error(self.load_error)
                    return

            checkpoint = torch.load(CHECKPOINT_PATH, map_location=self.device, weights_only=True)
            ckpt_classes = checkpoint.get("classes")
            if ckpt_classes != WASTE_MODEL_CLASSES:
                self.load_error = (
                    f"Checkpoint classes {ckpt_classes} do not match exact UrbanPulse 8 classes {WASTE_MODEL_CLASSES}."
                )
                logger.error(self.load_error)
                return

            model = models.mobilenet_v3_small(weights=None)
            in_features = model.classifier[-1].in_features
            model.classifier[-1] = nn.Linear(in_features, len(WASTE_MODEL_CLASSES))
            model.load_state_dict(checkpoint["state_dict"], strict=True)
            model.to(self.device)
            model.eval()

            input_size = int(checkpoint.get("input_size", 224))
            mean = checkpoint.get("normalize_mean", [0.485, 0.456, 0.406])
            std = checkpoint.get("normalize_std", [0.229, 0.224, 0.225])

            self.transform = transforms.Compose([
                transforms.Resize(256),
                transforms.CenterCrop(input_size),
                transforms.ToTensor(),
                transforms.Normalize(mean, std),
            ])
            self.model = model
            self.model_version = str(checkpoint.get("model_version", "mobilenet_v3_small_v1"))
            self.input_size = input_size

            # Sanity-check forward pass on dummy tensor so we only report AVAILABLE if inference executes
            with torch.no_grad():
                dummy = torch.zeros(1, 3, input_size, input_size, device=self.device)
                out = model(dummy)
                if out.shape != (1, len(WASTE_MODEL_CLASSES)):
                    raise RuntimeError(f"Unexpected output tensor shape: {tuple(out.shape)}")

            if METRICS_PATH.is_file():
                raw_m = json.loads(METRICS_PATH.read_text(encoding="utf-8"))
                self.metrics_summary = {
                    "dataset_source": raw_m.get("dataset_source"),
                    "dataset_license": raw_m.get("dataset_license"),
                    "test_accuracy": raw_m.get("test_metrics", {}).get("accuracy"),
                    "test_macro_f1": raw_m.get("test_metrics", {}).get("macro_f1"),
                    "dataset_splits": raw_m.get("dataset_splits"),
                }

            self.ready = True
            logger.info(
                "Loaded %s checkpoint (%s) from %s with %d classes.",
                MODEL_NAME,
                self.model_version,
                CHECKPOINT_PATH,
                len(self.classes),
            )
        except Exception as exc:
            self.load_error = f"Failed to load MobileNetV3-Small checkpoint: {exc}"
            logger.exception(self.load_error)


state = LoadedClassifierState()


@app.on_event("startup")
def on_startup() -> None:
    state.load()


def detect_magic_mime(data: bytes) -> Optional[str]:
    if len(data) < 12:
        return None
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "AVAILABLE" if state.ready else "MODEL_NOT_AVAILABLE",
        "checkpoint_loaded": state.ready,
        "checkpoint_path": str(CHECKPOINT_PATH.name),
        "model_name": MODEL_NAME,
        "model_version": state.model_version if state.ready else None,
        "target_classes": WASTE_MODEL_CLASSES,
        "manual_other_excluded": True,
        "confidence_threshold": CONFIDENCE_THRESHOLD,
        "metrics": state.metrics_summary,
        "reason": (
            f"Trained {MODEL_NAME} ({state.model_version}) checkpoint loaded and verified."
            if state.ready
            else (state.load_error or "Trained MobileNetV3-Small checkpoint is not loaded.")
        ),
    }


@app.post("/predict")
async def predict_waste(
    file: UploadFile = File(...),
    is_manual_other: Optional[str] = Form(None),
) -> JSONResponse:
    if (is_manual_other or "").strip().lower() in ("true", "1", "yes"):
        return JSONResponse(
            status_code=400,
            content={
                "status": "FAILED",
                "error": "MANUAL_OTHER_EXCLUDED",
                "predicted_category": None,
                "confidence": None,
                "model_name": MODEL_NAME,
                "model_version": state.model_version if state.ready else None,
                "uncertainty_flag": True,
                "requires_manual_review": True,
                "explanation": "OTHER is a manual category excluded from AI waste classification.",
            },
        )

    if not state.ready or state.model is None or state.transform is None:
        return JSONResponse(
            status_code=503,
            content={
                "status": "MODEL_NOT_AVAILABLE",
                "error": "MODEL_NOT_AVAILABLE",
                "predicted_category": None,
                "confidence": None,
                "top_predictions": [],
                "model_name": MODEL_NAME,
                "model_version": None,
                "target_classes": WASTE_MODEL_CLASSES,
                "uncertainty_flag": True,
                "requires_manual_review": True,
                "explanation": state.load_error or "Trained MobileNetV3-Small checkpoint is not loaded.",
            },
        )

    data = await file.read()
    if not data:
        return JSONResponse(
            status_code=400,
            content={
                "status": "INVALID_IMAGE",
                "error": "EMPTY_FILE",
                "predicted_category": None,
                "confidence": None,
                "model_name": MODEL_NAME,
                "model_version": state.model_version,
                "uncertainty_flag": True,
                "requires_manual_review": True,
                "explanation": "Uploaded file is empty.",
            },
        )
    if len(data) > MAX_UPLOAD_BYTES:
        return JSONResponse(
            status_code=400,
            content={
                "status": "INVALID_IMAGE",
                "error": "FILE_TOO_LARGE",
                "predicted_category": None,
                "confidence": None,
                "model_name": MODEL_NAME,
                "model_version": state.model_version,
                "uncertainty_flag": True,
                "requires_manual_review": True,
                "explanation": f"Image exceeds max size of {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
            },
        )
    if not detect_magic_mime(data):
        return JSONResponse(
            status_code=400,
            content={
                "status": "INVALID_IMAGE",
                "error": "INVALID_IMAGE_FILE",
                "predicted_category": None,
                "confidence": None,
                "model_name": MODEL_NAME,
                "model_version": state.model_version,
                "uncertainty_flag": True,
                "requires_manual_review": True,
                "explanation": "Invalid file type. Upload a valid JPEG, PNG, or WebP photograph.",
            },
        )

    try:
        with Image.open(io.BytesIO(data)) as im:
            fmt = (im.format or "").upper()
            if fmt not in ALLOWED_PIL_FORMATS:
                raise ValueError(f"Unsupported format: {fmt}")
            rgb = im.convert("RGB")
            rgb.load()
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        logger.warning("Corrupted waste image rejected: %s", exc)
        return JSONResponse(
            status_code=400,
            content={
                "status": "INVALID_IMAGE",
                "error": "CORRUPTED_IMAGE",
                "predicted_category": None,
                "confidence": None,
                "model_name": MODEL_NAME,
                "model_version": state.model_version,
                "uncertainty_flag": True,
                "requires_manual_review": True,
                "explanation": f"Could not decode waste image: {exc}",
            },
        )

    tensor = state.transform(rgb).unsqueeze(0).to(state.device)
    t_infer = time.perf_counter()
    with torch.no_grad():
        logits = state.model(tensor)
        probs = torch.softmax(logits, dim=1)[0].cpu().tolist()
    latency_ms = round((time.perf_counter() - t_infer) * 1000.0, 2)

    ranked = sorted(
        zip(state.classes, probs),
        key=lambda item: item[1],
        reverse=True,
    )
    top_label, top_conf = ranked[0]
    top_conf_rounded = round(float(top_conf), 4)
    is_uncertain = top_conf < CONFIDENCE_THRESHOLD

    top_predictions = [
        {"category": label, "confidence": round(float(prob), 4)}
        for label, prob in ranked[:3]
    ]
    all_probabilities = {
        label: round(float(prob), 4) for label, prob in ranked
    }

    explanation = (
        f"Low confidence ({top_conf_rounded * 100:.1f}% < {CONFIDENCE_THRESHOLD * 100:.0f}% threshold). "
        f"Top candidate is {top_label}, but please confirm manually or choose OTHER if it does not match the 8 classes."
        if is_uncertain
        else f"Classified as {top_label} with {top_conf_rounded * 100:.1f}% model confidence by {MODEL_NAME} ({state.model_version}). "
        "Review and override manually if needed."
    )

    logger.info(
        "Predicted %s (conf=%.4f uncertain=%s) version=%s",
        top_label,
        top_conf_rounded,
        is_uncertain,
        state.model_version,
    )

    return JSONResponse(
        status_code=200,
        content={
            "status": "UNCERTAIN" if is_uncertain else "COMPLETED",
            "predicted_category": top_label,
            "confidence": top_conf_rounded,
            "top_predictions": top_predictions,
            "probabilities": all_probabilities,
            "model_name": MODEL_NAME,
            "model_version": state.model_version,
            "target_classes": WASTE_MODEL_CLASSES,
            "uncertainty_flag": is_uncertain,
            "requires_manual_review": is_uncertain,
            "manual_fallback_allowed": True,
            "confidence_threshold": CONFIDENCE_THRESHOLD,
            "latency_ms": latency_ms,
            "explanation": explanation,
        },
    )
