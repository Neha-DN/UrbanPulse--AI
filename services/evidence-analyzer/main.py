"""
UrbanPulse AI — OpenCV Evidence Quality Analyzer Service

Performs genuine computer-vision image-quality checks on worker-uploaded proof photos:
  1. File integrity & format validation (magic bytes + Pillow decode + OpenCV imdecode)
  2. Resolution sufficiency check (width x height)
  3. Blur / out-of-focus detection using Laplacian variance (cv2.Laplacian)
  4. Brightness / exposure analysis (mean luminance + clipped dark/bright pixel ratios)
  5. Duplicate & near-duplicate detection (SHA-256 + 64-bit OpenCV dHash + Hamming distance)

IMPORTANT HONESTY BOUNDARY:
OpenCV checks technical image quality and visual similarity only. It CANNOT
independently verify whether an image depicts the reported complaint location
or proves that municipal work was actually completed. Final approval and
complaint resolution MUST remain under human/administrator control.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import time
from typing import Any, Optional

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError

logging.basicConfig(level=logging.INFO, format="[evidence-analyzer] %(levelname)s %(message)s")
logger = logging.getLogger("evidence-analyzer")

MODEL_NAME = "OpenCV Evidence Quality Analyzer"
MODEL_VERSION = f"opencv-{cv2.__version__}"
MAX_UPLOAD_BYTES = int(os.getenv("EVIDENCE_MAX_BYTES", str(8 * 1024 * 1024)))
BLUR_THRESHOLD = float(os.getenv("EVIDENCE_BLUR_THRESHOLD", "60.0"))
MIN_BRIGHTNESS = float(os.getenv("EVIDENCE_MIN_BRIGHTNESS", "35.0"))
MAX_BRIGHTNESS = float(os.getenv("EVIDENCE_MAX_BRIGHTNESS", "230.0"))
MIN_CONTRAST_STD = float(os.getenv("EVIDENCE_MIN_CONTRAST_STD", "20.0"))
DARK_PIXEL_RATIO_THRESHOLD = float(os.getenv("EVIDENCE_DARK_PIXEL_RATIO", "0.70"))
BRIGHT_PIXEL_RATIO_THRESHOLD = float(os.getenv("EVIDENCE_BRIGHT_PIXEL_RATIO", "0.70"))
MIN_WIDTH = int(os.getenv("EVIDENCE_MIN_WIDTH", "320"))
MIN_HEIGHT = int(os.getenv("EVIDENCE_MIN_HEIGHT", "240"))
DUPLICATE_HAMMING_THRESHOLD = int(os.getenv("EVIDENCE_DUPLICATE_HAMMING_THRESHOLD", "6"))
ALLOWED_PIL_FORMATS = {"JPEG", "PNG", "WEBP"}

DISCLAIMER = (
    "OpenCV analyzes technical image quality (blur, brightness, resolution, file integrity) "
    "and visual similarity only. It cannot verify whether the photograph is relevant to the "
    "reported complaint or proves actual work completion. Final resolution always requires human/admin approval."
)

app = FastAPI(title="UrbanPulse AI — OpenCV Evidence Quality Analyzer", version=MODEL_VERSION)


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


def decode_and_validate_image(data: bytes) -> tuple[Optional[np.ndarray], Optional[dict[str, Any]], Optional[str]]:
    """Validates magic bytes, Pillow integrity, and decodes into an OpenCV BGR array."""
    if not data:
        return None, None, "Uploaded image file is empty."
    if len(data) > MAX_UPLOAD_BYTES:
        return None, None, f"Image exceeds maximum allowed size of {MAX_UPLOAD_BYTES // (1024 * 1024)} MB."

    detected_mime = detect_magic_mime(data)
    if not detected_mime:
        return None, None, "Unsupported or invalid file signature. Upload a valid JPEG, PNG, or WebP image."

    # Pillow structural check (catches truncated/corrupted headers & disguised files)
    try:
        with Image.open(io.BytesIO(data)) as pil_img:
            pil_format = (pil_img.format or "").upper()
            if pil_format not in ALLOWED_PIL_FORMATS:
                return None, None, f"Unsupported image format '{pil_format}'. Allowed: JPEG, PNG, WebP."
            pil_img.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        return None, None, f"Corrupted or unreadable image file: {exc}"

    # Re-open with OpenCV for actual pixel matrix decoding
    arr = np.frombuffer(data, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None or bgr.size == 0:
        return None, None, "OpenCV failed to decode image pixel data (file may be corrupted)."

    height, width = bgr.shape[:2]
    if width <= 0 or height <= 0:
        return None, None, "Decoded image has invalid dimensions."

    # Secondary strict check: ensure image can also be decoded fully by Pillow
    try:
        with Image.open(io.BytesIO(data)) as pil_img:
            pil_img.load()
    except (OSError, ValueError) as exc:
        return None, None, f"Image pixel stream is truncated or corrupted: {exc}"

    meta = {
        "mime_type": detected_mime,
        "width": int(width),
        "height": int(height),
        "channels": int(bgr.shape[2]) if bgr.ndim == 3 else 1,
        "file_size_bytes": len(data),
    }
    return bgr, meta, None


def compute_dhash(bgr: np.ndarray, hash_size: int = 8) -> str:
    """Computes a 64-bit perceptual difference hash (dHash) using OpenCV."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    resized = cv2.resize(gray, (hash_size + 1, hash_size), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = diff.flatten()
    value = 0
    for bit in bits:
        value = (value << 1) | int(bool(bit))
    hex_len = (hash_size * hash_size) // 4
    return f"{value:0{hex_len}x}"


def hamming_distance_hex(h1: str, h2: str) -> Optional[int]:
    try:
        if len(h1) != len(h2):
            return None
        return (int(h1, 16) ^ int(h2, 16)).bit_count()
    except ValueError:
        return None


def compute_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@app.get("/health")
def health() -> dict[str, Any]:
    try:
        # Sanity-verify OpenCV Laplacian works on a tiny array
        test = np.zeros((16, 16), dtype=np.uint8)
        _ = float(cv2.Laplacian(test, cv2.CV_64F).var())
        ready = True
        reason = f"OpenCV {cv2.__version__} loaded and verified."
    except Exception as exc:
        ready = False
        reason = f"OpenCV runtime verification failed: {exc}"

    return {
        "status": "AVAILABLE" if ready else "MODEL_NOT_AVAILABLE",
        "opencv_loaded": ready,
        "model_name": MODEL_NAME,
        "model_version": MODEL_VERSION,
        "checks": [
            "BLUR_LAPLACIAN_VARIANCE",
            "BRIGHTNESS_EXPOSURE",
            "CONTRAST_STDDEV",
            "RESOLUTION_CHECK",
            "IMAGE_INTEGRITY",
            "DUPLICATE_PERCEPTUAL_HASH",
        ],
        "thresholds": {
            "blur_min_laplacian_variance": BLUR_THRESHOLD,
            "min_brightness": MIN_BRIGHTNESS,
            "max_brightness": MAX_BRIGHTNESS,
            "min_contrast_stddev": MIN_CONTRAST_STD,
            "dark_pixel_ratio_max": DARK_PIXEL_RATIO_THRESHOLD,
            "bright_pixel_ratio_max": BRIGHT_PIXEL_RATIO_THRESHOLD,
            "min_width": MIN_WIDTH,
            "min_height": MIN_HEIGHT,
            "duplicate_hamming_max": DUPLICATE_HAMMING_THRESHOLD,
        },
        "disclaimer": DISCLAIMER,
        "reason": reason,
    }


@app.post("/analyze")
async def analyze_evidence(
    file: UploadFile = File(...),
    before_file: Optional[UploadFile] = File(None),
    before_sha256: Optional[str] = Form(None),
    known_hashes: Optional[str] = Form(None),
    min_width: Optional[int] = Form(None),
    min_height: Optional[int] = Form(None),
) -> JSONResponse:
    """
    Analyzes a single worker-uploaded after-work photograph with OpenCV.
    Optionally compares against the before-work image and/or prior evidence hashes.
    """
    t_start = time.perf_counter()
    data = await file.read()
    bgr, meta, decode_err = decode_and_validate_image(data)

    if decode_err or bgr is None or meta is None:
        logger.warning("Invalid evidence upload rejected: %s", decode_err)
        return JSONResponse(
            status_code=200,
            content={
                "status": "INVALID_IMAGE",
                "quality_status": "INVALID_IMAGE",
                "model_name": MODEL_NAME,
                "model_version": MODEL_VERSION,
                "blur_score": None,
                "brightness_score": None,
                "dark_pixel_ratio": None,
                "overexposed_pixel_ratio": None,
                "resolution": None,
                "file_size_bytes": len(data),
                "mime_type": detect_magic_mime(data),
                "sha256_hash": compute_sha256(data) if data else None,
                "perceptual_hash": None,
                "duplicate_warning": False,
                "duplicate_matches": [],
                "flags": ["INVALID_OR_CORRUPTED_IMAGE"],
                "reasons": [decode_err or "Image could not be decoded."],
                "requires_human_review": True,
                "can_auto_resolve": False,
                "requiresHumanReview": True,
                "canAutoResolve": False,
                "processing_time_ms": round((time.perf_counter() - t_start) * 1000.0, 2),
                "disclaimer": DISCLAIMER,
            },
        )

    width = meta["width"]
    height = meta["height"]
    sha256_hash = compute_sha256(data)
    dhash = compute_dhash(bgr)

    flags: list[str] = []
    reasons: list[str] = []
    duplicate_matches: list[dict[str, Any]] = []

    # 1. Resolution check
    req_w = int(min_width) if min_width and min_width > 0 else MIN_WIDTH
    req_h = int(min_height) if min_height and min_height > 0 else MIN_HEIGHT
    if width < req_w or height < req_h:
        flags.append("LOW_RESOLUTION")
        reasons.append(
            f"Image resolution ({width}x{height}) is below the minimum recommended threshold ({req_w}x{req_h})."
        )

    # 2. Blur / Focus check (Laplacian variance on grayscale image)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    if blur_score < BLUR_THRESHOLD:
        flags.append("POTENTIALLY_BLURRY_IMAGE")
        reasons.append(
            f"Image appears blurry or out of focus (Laplacian variance {blur_score:.2f} < {BLUR_THRESHOLD:.1f})."
        )

    # 3. Brightness, Exposure & Contrast analysis
    brightness_score = float(np.mean(gray))
    contrast_score = float(np.std(gray))
    dark_pixel_ratio = float(np.mean(gray < 25))
    overexposed_pixel_ratio = float(np.mean(gray > 240))

    if brightness_score < MIN_BRIGHTNESS or dark_pixel_ratio > DARK_PIXEL_RATIO_THRESHOLD:
        flags.append("VERY_DARK_IMAGE")
        reasons.append(
            f"Image is very dark/underexposed (mean brightness {brightness_score:.1f}/255, "
            f"{dark_pixel_ratio * 100:.1f}% dark pixels)."
        )
    elif brightness_score > MAX_BRIGHTNESS or overexposed_pixel_ratio > BRIGHT_PIXEL_RATIO_THRESHOLD:
        flags.append("OVEREXPOSED_IMAGE")
        reasons.append(
            f"Image is overexposed/too bright (mean brightness {brightness_score:.1f}/255, "
            f"{overexposed_pixel_ratio * 100:.1f}% clipped bright pixels)."
        )

    if contrast_score < MIN_CONTRAST_STD:
        flags.append("LOW_CONTRAST_IMAGE")
        reasons.append(
            f"Image has low contrast (grayscale standard deviation {contrast_score:.1f} < {MIN_CONTRAST_STD:.1f})."
        )

    # 4. Duplicate / Near-Duplicate check against before-work image
    clean_before_sha = (before_sha256 or "").strip().lower()
    if clean_before_sha and clean_before_sha == sha256_hash:
        flags.append("IDENTICAL_FILE_HASH_TO_BEFORE_IMAGE")
        reasons.append("Exact SHA-256 hash matches the original BEFORE-work photograph.")
        duplicate_matches.append(
            {"source": "BEFORE_IMAGE", "match_type": "EXACT_SHA256", "hamming_distance": 0}
        )

    if before_file is not None:
        before_bytes = await before_file.read()
        if before_bytes:
            before_sha = compute_sha256(before_bytes)
            if before_sha == sha256_hash and not any(
                m["source"] == "BEFORE_IMAGE" and m["match_type"] == "EXACT_SHA256"
                for m in duplicate_matches
            ):
                flags.append("IDENTICAL_FILE_HASH_TO_BEFORE_IMAGE")
                reasons.append("Exact SHA-256 hash matches the original BEFORE-work photograph.")
                duplicate_matches.append(
                    {"source": "BEFORE_IMAGE", "match_type": "EXACT_SHA256", "hamming_distance": 0}
                )
            else:
                before_bgr, _, before_err = decode_and_validate_image(before_bytes)
                if before_bgr is not None and before_err is None:
                    before_dhash = compute_dhash(before_bgr)
                    dist = hamming_distance_hex(dhash, before_dhash)
                    if dist is not None and dist <= DUPLICATE_HAMMING_THRESHOLD:
                        flags.append("NEAR_DUPLICATE_OF_BEFORE_IMAGE")
                        reasons.append(
                            f"Perceptual hash (dHash) is nearly identical to the BEFORE-work photo "
                            f"(Hamming distance {dist} <= {DUPLICATE_HAMMING_THRESHOLD})."
                        )
                        duplicate_matches.append(
                            {
                                "source": "BEFORE_IMAGE",
                                "match_type": "PERCEPTUAL_DHASH",
                                "hamming_distance": dist,
                                "before_dhash": before_dhash,
                            }
                        )

    # 5. Optional duplicate check against prior evidence hashes (JSON list)
    if known_hashes:
        try:
            parsed_known = json.loads(known_hashes)
            if isinstance(parsed_known, list):
                for entry in parsed_known[:200]:
                    if not isinstance(entry, dict):
                        continue
                    label = str(entry.get("label") or entry.get("storageKey") or "PRIOR_EVIDENCE")[:80]
                    k_sha = str(entry.get("sha256") or "").strip().lower()
                    k_dhash = str(entry.get("dhash") or "").strip().lower()
                    if k_sha and k_sha == sha256_hash:
                        if "POTENTIAL_DUPLICATE_EVIDENCE" not in flags:
                            flags.append("POTENTIAL_DUPLICATE_EVIDENCE")
                        reasons.append(f"Exact SHA-256 match with previously submitted evidence ({label}).")
                        duplicate_matches.append(
                            {"source": label, "match_type": "EXACT_SHA256", "hamming_distance": 0}
                        )
                    elif k_dhash:
                        dist = hamming_distance_hex(dhash, k_dhash)
                        if dist is not None and dist <= DUPLICATE_HAMMING_THRESHOLD:
                            if "POTENTIAL_DUPLICATE_EVIDENCE" not in flags:
                                flags.append("POTENTIAL_DUPLICATE_EVIDENCE")
                            reasons.append(
                                f"Perceptual hash match with previously submitted evidence ({label}, "
                                f"Hamming distance {dist})."
                            )
                            duplicate_matches.append(
                                {"source": label, "match_type": "PERCEPTUAL_DHASH", "hamming_distance": dist}
                            )
        except json.JSONDecodeError:
            logger.warning("Ignored malformed known_hashes payload.")

    duplicate_warning = len(duplicate_matches) > 0
    flagged = len(flags) > 0
    quality_status = "FLAGGED" if flagged else "PASSED"
    if not reasons:
        reasons.append(
            f"Technical image quality checks passed ({width}x{height}, blur {blur_score:.1f}, "
            f"brightness {brightness_score:.1f}/255). Final work approval still requires human/admin review."
        )

    logger.info(
        "Analyzed image %dx%d status=%s blur=%.2f brightness=%.1f dup=%s flags=%s",
        width,
        height,
        quality_status,
        blur_score,
        brightness_score,
        duplicate_warning,
        flags,
    )

    return JSONResponse(
        status_code=200,
        content={
            "status": quality_status,
            "quality_status": quality_status,
            "model_name": MODEL_NAME,
            "model_version": MODEL_VERSION,
            "blur_score": round(blur_score, 3),
            "brightness_score": round(brightness_score, 3),
            "contrast_score": round(contrast_score, 3),
            "dark_pixel_ratio": round(dark_pixel_ratio, 4),
            "overexposed_pixel_ratio": round(overexposed_pixel_ratio, 4),
            "resolution": {"width": width, "height": height},
            "file_size_bytes": meta["file_size_bytes"],
            "mime_type": meta["mime_type"],
            "sha256_hash": sha256_hash,
            "perceptual_hash": dhash,
            "duplicate_warning": duplicate_warning,
            "duplicate_matches": duplicate_matches,
            "flags": flags,
            "reasons": reasons,
            # Honesty guarantee: OpenCV never replaces human verification of actual work completion
            "requires_human_review": True,
            "flagged_for_attention": flagged,
            "can_auto_resolve": False,
            "requiresHumanReview": True,
            "canAutoResolve": False,
            "processing_time_ms": round((time.perf_counter() - t_start) * 1000.0, 2),
            "disclaimer": DISCLAIMER,
        },
    )
