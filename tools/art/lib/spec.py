"""Shared constants of the art pipeline. Mirrors src/client/render/gl/g3/materials.ts: change both."""

MATERIALS = [
    "concrete", "plaster", "tile", "brick", "panel", "corrugated", "steel", "rust",
    "roof", "asphalt", "paving", "plastic", "cloth", "grille", "leather", "wood",
]
KIND = {"solid": 0, "window": 1, "atlas": 2, "screen": 3, "facade": 4}
SLOT = {"none": 0, "tint": 1, "glow": 2, "primary": 3, "secondary": 4, "accent": 5, "danger": 6, "warm": 7}

POS_SCALE = 16.0  # steps per world unit
UV_SCALE = 1024.0
