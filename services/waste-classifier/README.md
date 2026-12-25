# UrbanPulse AI — MobileNetV3-Small 8-Class Waste Classifier

Genuine PyTorch transfer-learning pipeline and FastAPI inference service using `torchvision.models.mobilenet_v3_small` fine-tuned on the exact 8 UrbanPulse AI waste classes:

`ORGANIC`, `PLASTIC`, `PAPER`, `METAL`, `GLASS`, `TEXTILE`, `E_WASTE`, `RESIDUAL`

Manual `OTHER` is intentionally excluded from the model and automatic facility matching.

## Dataset & License
- **Source**: [`NeoAivara/Waste_Classification_data`](https://huggingface.co/datasets/NeoAivara/Waste_Classification_data) (Hugging Face Hub)
- **License**: Apache-2.0
- **12 → 8 Class Mapping**:
  - `biological` → `ORGANIC`
  - `plastic` → `PLASTIC`
  - `paper`, `cardboard` → `PAPER`
  - `metal` → `METAL`
  - `brown-glass`, `green-glass`, `white-glass` → `GLASS`
  - `clothes`, `shoes` → `TEXTILE`
  - `battery` → `E_WASTE`
  - `trash` → `RESIDUAL`

## Prepare, Train & Serve Locally
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r services/waste-classifier/requirements.txt

# 1. Download and prepare stratified, SHA-256-deduplicated dataset
python services/waste-classifier/prepare_dataset.py --download --max-per-class 650

# 2. Fine-tune pretrained MobileNetV3-Small and evaluate on held-out test set
python services/waste-classifier/train.py

# 3. Start FastAPI inference service
uvicorn main:app --app-dir services/waste-classifier --host 127.0.0.1 --port 8001
```
