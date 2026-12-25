"""
Genuine OpenCV Evidence Quality Analyzer end-to-end verification tests.
Tests /health and /analyze against real uploaded photographs plus controlled
synthetic edge cases (blur, dark, overexposed, low-contrast, low-res, duplicate, corrupted).
"""

from __future__ import annotations

import io
import json
import sys
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8002"
UPLOADS_DIR = Path(__file__).resolve().parents[2] / "uploads"


def post_multipart(url: str, files: dict[str, tuple[str, bytes, str]], fields: dict[str, str] | None = None) -> tuple[int, dict]:
    boundary = "----UrbanPulseOpenCVTestBoundary7MA4YWxkTrZu0gW"
    parts: list[bytes] = []
    for k, v in (fields or {}).items():
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode("utf-8")
        )
    for field_name, (filename, data, mime) in files.items():
        parts.append(
            (
                f"--{boundary}\r\n"
                f"Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
                f"Content-Type: {mime}\r\n\r\n"
            ).encode("utf-8")
            + data
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def encode_jpg(arr_bgr: np.ndarray, quality: int = 92) -> bytes:
    ok, buf = cv2.imencode(".jpg", arr_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    assert ok
    return buf.tobytes()


def assert_human_review_locked(res: dict) -> None:
    assert res["requires_human_review"] is True
    assert res["can_auto_resolve"] is False
    assert res["requiresHumanReview"] is True
    assert res["canAutoResolve"] is False
    assert isinstance(res["processing_time_ms"], (int, float)) and res["processing_time_ms"] >= 0
    assert res["disclaimer"]


def main() -> None:
    with urllib.request.urlopen(f"{BASE_URL}/health", timeout=10) as r:
        health = json.loads(r.read().decode("utf-8"))
    assert health["status"] == "AVAILABLE" and health["opencv_loaded"] is True
    print("HEALTH:", json.dumps({
        "status": health["status"],
        "model_version": health["model_version"],
        "checks": health["checks"],
    }))

    # 1. Analyze ALL real photos in uploads/
    real_files = sorted(UPLOADS_DIR.glob("*.jpg"))
    assert len(real_files) >= 1, "No real upload files found."
    real_results = []
    known = []
    for p in real_files:
        raw = p.read_bytes()
        code, res = post_multipart(
            f"{BASE_URL}/analyze",
            {"file": (p.name, raw, "image/jpeg")},
            {"known_hashes": json.dumps(known)},
        )
        assert code == 200
        assert_human_review_locked(res)
        real_results.append({
            "file": p.name,
            "status": res["status"],
            "res": f"{res['resolution']['width']}x{res['resolution']['height']}",
            "blur": res["blur_score"],
            "brightness": res["brightness_score"],
            "contrast": res["contrast_score"],
            "dup": res["duplicate_warning"],
            "flags": res["flags"],
            "ms": res["processing_time_ms"],
        })
        known.append({"label": p.name, "sha256": res["sha256_hash"], "dhash": res["perceptual_hash"]})

    print("REAL_UPLOADS:")
    for item in real_results:
        print(" ", json.dumps(item))

    # 2. Controlled blur test
    sharp = np.zeros((480, 640, 3), dtype=np.uint8)
    for y in range(0, 480, 20):
        for x in range(0, 640, 20):
            if ((x // 20) + (y // 20)) % 2 == 0:
                sharp[y:y + 20, x:x + 20] = (220, 220, 220)
            else:
                sharp[y:y + 20, x:x + 20] = (30, 30, 30)
    blurry = cv2.GaussianBlur(sharp, (51, 51), 20)
    _, r_sharp = post_multipart(f"{BASE_URL}/analyze", {"file": ("sharp.jpg", encode_jpg(sharp), "image/jpeg")})
    _, r_blur = post_multipart(f"{BASE_URL}/analyze", {"file": ("blur.jpg", encode_jpg(blurry), "image/jpeg")})
    assert_human_review_locked(r_sharp)
    assert_human_review_locked(r_blur)
    assert "POTENTIALLY_BLURRY_IMAGE" not in r_sharp["flags"]
    assert "POTENTIALLY_BLURRY_IMAGE" in r_blur["flags"]

    # 3. Dark, overexposed, low-contrast, low-res, duplicate before/after, corrupted
    dark = np.full((480, 640, 3), 10, dtype=np.uint8)
    _, r_dark = post_multipart(f"{BASE_URL}/analyze", {"file": ("dark.jpg", encode_jpg(dark), "image/jpeg")})
    assert "VERY_DARK_IMAGE" in r_dark["flags"]

    bright = np.full((480, 640, 3), 250, dtype=np.uint8)
    _, r_bright = post_multipart(f"{BASE_URL}/analyze", {"file": ("bright.jpg", encode_jpg(bright), "image/jpeg")})
    assert "OVEREXPOSED_IMAGE" in r_bright["flags"]

    flat = np.full((480, 640, 3), 128, dtype=np.uint8)
    _, r_flat = post_multipart(f"{BASE_URL}/analyze", {"file": ("flat.jpg", encode_jpg(flat), "image/jpeg")})
    assert "LOW_CONTRAST_IMAGE" in r_flat["flags"]

    tiny = np.random.randint(0, 255, (80, 100, 3), dtype=np.uint8)
    _, r_tiny = post_multipart(f"{BASE_URL}/analyze", {"file": ("tiny.jpg", encode_jpg(tiny), "image/jpeg")})
    assert "LOW_RESOLUTION" in r_tiny["flags"]

    sharp_bytes = encode_jpg(sharp)
    _, r_dup = post_multipart(
        f"{BASE_URL}/analyze",
        {
            "file": ("after.jpg", sharp_bytes, "image/jpeg"),
            "before_file": ("before.jpg", sharp_bytes, "image/jpeg"),
        },
    )
    assert r_dup["duplicate_warning"] is True
    assert "IDENTICAL_FILE_HASH_TO_BEFORE_IMAGE" in r_dup["flags"]

    _, r_bad = post_multipart(f"{BASE_URL}/analyze", {"file": ("fake.jpg", b"not a real jpeg file at all", "image/jpeg")})
    assert r_bad["status"] == "INVALID_IMAGE"
    assert "INVALID_OR_CORRUPTED_IMAGE" in r_bad["flags"]
    assert_human_review_locked(r_bad)

    print("EDGE_CASES_PASSED:", json.dumps({
        "sharp_blur_score": r_sharp["blur_score"],
        "blur_blur_score": r_blur["blur_score"],
        "dark_flags": r_dark["flags"],
        "bright_flags": r_bright["flags"],
        "flat_contrast": r_flat["contrast_score"],
        "tiny_flags": r_tiny["flags"],
        "dup_flags": r_dup["flags"],
        "bad_status": r_bad["status"],
    }))


if __name__ == "__main__":
    main()
