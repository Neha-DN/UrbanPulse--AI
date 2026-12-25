"""
Genuine MobileNetV3-Small waste classification inference verification script.
Tests /health and /predict against held-out real test images, manual OTHER rejection,
and corrupted/spoofed uploads.
"""

from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8001"
TEST_DIR = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("/tmp/urbanpulse_datasets/waste_8class/test")


def post_multipart(url: str, files: dict[str, tuple[str, bytes, str]], fields: dict[str, str] | None = None) -> tuple[int, dict]:
    boundary = "----UrbanPulseWasteTestBoundary7MA4YWxkTrZu0gW"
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
    req = urllib.request.Request(
        url,
        data=b"".join(parts),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


def main() -> None:
    with urllib.request.urlopen(f"{BASE_URL}/health", timeout=10) as r:
        health = json.loads(r.read().decode("utf-8"))
    assert health["status"] == "AVAILABLE" and health["checkpoint_loaded"] is True
    assert len(health["target_classes"]) == 8 and "OTHER" not in health["target_classes"]
    print("HEALTH:", json.dumps({
        "status": health["status"],
        "model_version": health["model_version"],
        "classes": health["target_classes"],
        "metrics": health["metrics"],
    }))

    # Test 1 genuine held-out image per class
    results = []
    correct = 0
    for cls in health["target_classes"]:
        cls_dir = TEST_DIR / cls
        sample = sorted(cls_dir.glob("*.jpg"))[0]
        code, res = post_multipart(
            f"{BASE_URL}/predict",
            {"file": (sample.name, sample.read_bytes(), "image/jpeg")},
            {"is_manual_other": "false"},
        )
        assert code == 200
        assert res["predicted_category"] in health["target_classes"]
        assert "OTHER" not in (res.get("probabilities") or {})
        assert isinstance(res["latency_ms"], (int, float)) and res["latency_ms"] >= 0
        is_hit = res["predicted_category"] == cls
        if is_hit:
            correct += 1
        results.append({
            "actual": cls,
            "file": sample.name,
            "predicted": res["predicted_category"],
            "confidence": res["confidence"],
            "status": res["status"],
            "latency_ms": res["latency_ms"],
            "correct": is_hit,
        })

    print(f"REAL_INFERENCE_SAMPLES ({correct}/8 exact matches):")
    for item in results:
        print(" ", json.dumps(item))

    # Test manual OTHER rejection
    any_sample = sorted((TEST_DIR / "PLASTIC").glob("*.jpg"))[0]
    code_other, res_other = post_multipart(
        f"{BASE_URL}/predict",
        {"file": (any_sample.name, any_sample.read_bytes(), "image/jpeg")},
        {"is_manual_other": "true"},
    )
    assert code_other == 400 and res_other["error"] == "MANUAL_OTHER_EXCLUDED"

    # Test invalid spoofed file rejection
    code_bad, res_bad = post_multipart(
        f"{BASE_URL}/predict",
        {"file": ("spoof.jpg", b"not an image payload", "image/jpeg")},
    )
    assert code_bad == 400 and res_bad["error"] == "INVALID_IMAGE_FILE"
    print("GUARDS_PASSED:", json.dumps({"manual_other": res_other["error"], "spoofed_file": res_bad["error"]}))


if __name__ == "__main__":
    main()
