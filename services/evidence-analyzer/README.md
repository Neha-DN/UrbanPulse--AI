# UrbanPulse AI — OpenCV Evidence Quality Analyzer

Genuine Python + FastAPI service using OpenCV (`cv2`) to assess technical image quality and visual similarity of worker-uploaded completion photographs.

## Checks Implemented
1. **File integrity & format validation** — magic bytes, Pillow structural verify/load, OpenCV `cv2.imdecode`.
2. **Resolution sufficiency** — flags images below `EVIDENCE_MIN_WIDTH x EVIDENCE_MIN_HEIGHT` (default `320x240`).
3. **Blur detection** — Laplacian variance (`cv2.Laplacian(gray, cv2.CV_64F).var()`, default threshold `60.0`).
4. **Brightness & exposure** — grayscale mean luminance and clipped dark/bright pixel ratios.
5. **Duplicate & near-duplicate detection** — exact SHA-256 and 64-bit OpenCV perceptual difference hash (`dHash`) Hamming distance comparison against before-work photos and prior evidence hashes.

## Honest Scope Notice
OpenCV checks technical image quality and visual similarity only. It **cannot** verify whether an image is relevant to the reported complaint or prove that work was actually completed. All final approvals remain under human/administrator control (`can_auto_resolve: false`).

## Run Locally
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r services/evidence-analyzer/requirements.txt
uvicorn main:app --app-dir services/evidence-analyzer --host 127.0.0.1 --port 8002
```
