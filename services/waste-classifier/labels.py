"""Exact 8-class waste label definitions matching src/types/domain.ts (WASTE_MODEL_CLASSES)."""

WASTE_MODEL_CLASSES: list[str] = [
    "ORGANIC",
    "PLASTIC",
    "PAPER",
    "METAL",
    "GLASS",
    "TEXTILE",
    "E_WASTE",
    "RESIDUAL",
]

# Mapping from NeoAivara/Waste_Classification_data (Apache-2.0, 12-class garbage dataset)
# into UrbanPulse AI's exact 8 MobileNetV3-Small target classes.
# Note: Manual OTHER is intentionally excluded from all model classes.
DATASET_LABEL_TO_URBANPULSE: dict[str, str] = {
    "biological": "ORGANIC",
    "plastic": "PLASTIC",
    "paper": "PAPER",
    "cardboard": "PAPER",
    "metal": "METAL",
    "brown-glass": "GLASS",
    "green-glass": "GLASS",
    "white-glass": "GLASS",
    "clothes": "TEXTILE",
    "shoes": "TEXTILE",
    "battery": "E_WASTE",
    "trash": "RESIDUAL",
}

DATASET_SOURCE = "NeoAivara/Waste_Classification_data (Hugging Face Hub)"
DATASET_LICENSE = "Apache-2.0"
