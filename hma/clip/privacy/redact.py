"""Blacks out faces, tattoos and text in an image with CLIPSeg, before it is hashed.

Uses the prompts and default settings of RescueBox's image anonymizer
(https://github.com/UMass-Rescue/RescueBox, src/image-similarity), with the PyTorch CLIPSeg
model in place of its ONNX export. The settings can be changed with HMA_PRIVACY_* variables.
"""

import math
import os
import threading
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageFilter, ImageOps

MODEL = "CIDAS/clipseg-rd64-refined"
MODEL_REVISION = "999e0328d9e10b484360c477313983f9afdd7050"
LABELS = ("face", "tattoo", "text")
# Names the method; change the version if the code changes what the settings produce.
METHOD = "clipseg-blackout-v1:" + ",".join(LABELS)


@dataclass(frozen=True)
class Settings:
    # A pixel is blacked out when CLIPSeg's probability for any label is above this.
    threshold: float = 0.3
    # The mask is widened by this many pixels, then its edges are softened with this blur radius.
    dilate_pixels: int = 5
    feather_radius: float = 5.0

    @classmethod
    def from_env(cls) -> "Settings":
        """Settings from HMA_PRIVACY_THRESHOLD, HMA_PRIVACY_DILATE_PIXELS and
        HMA_PRIVACY_FEATHER_RADIUS; unset or empty keeps the default."""
        settings = cls(
            threshold=_env("HMA_PRIVACY_THRESHOLD", cls.threshold, float),
            dilate_pixels=_env("HMA_PRIVACY_DILATE_PIXELS", cls.dilate_pixels, int),
            feather_radius=_env("HMA_PRIVACY_FEATHER_RADIUS", cls.feather_radius, float),
        )
        if not 0 < settings.threshold < 1:
            raise ValueError("HMA_PRIVACY_THRESHOLD must be between 0 and 1")
        if settings.dilate_pixels < 0:
            raise ValueError("HMA_PRIVACY_DILATE_PIXELS must be 0 or more")
        if settings.feather_radius < 0:
            raise ValueError("HMA_PRIVACY_FEATHER_RADIUS must be 0 or more")
        return settings

    @property
    def protocol(self) -> str:
        """Stored with every private bank item, since the hashes depend on it: the method alone
        with the default settings (as RescueBox records it), else the method and the settings."""
        if self == DEFAULTS:
            return METHOD
        return (
            f"{METHOD};threshold={self.threshold:g},dilate={self.dilate_pixels},"
            f"feather={self.feather_radius:g}"
        )


DEFAULTS = Settings()


def _env(name: str, default, cast):
    value = os.getenv(name, "").strip()
    if not value:
        return default
    try:
        result = cast(value)
    except ValueError as e:
        raise ValueError(f"{name}={value!r} is not a valid {cast.__name__}") from e
    if not math.isfinite(result):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    return result


_model_lock = threading.Lock()
_model = None


def load_model():
    """The CLIPSeg processor and model, loaded once from the image's pinned copy."""
    global _model
    with _model_lock:
        if _model is None:
            from transformers import CLIPSegForImageSegmentation, CLIPSegProcessor

            processor = CLIPSegProcessor.from_pretrained(MODEL, revision=MODEL_REVISION)
            model = CLIPSegForImageSegmentation.from_pretrained(MODEL, revision=MODEL_REVISION)
            _model = (processor, model.eval())
        return _model


def label_probabilities(image: Image.Image) -> np.ndarray:
    """CLIPSeg's probability for each label at each pixel of its 352x352 output."""
    import torch

    processor, model = load_model()
    # Preprocess the image once and share its pixels across the labels.
    inputs = processor(text=list(LABELS), images=image, padding=True, return_tensors="pt")
    inputs["pixel_values"] = inputs["pixel_values"].expand(len(LABELS), -1, -1, -1)
    with torch.inference_mode():
        logits = model(**inputs).logits
    return torch.sigmoid(logits).reshape(len(LABELS), *logits.shape[-2:]).numpy()


def mask_from_probabilities(
    probabilities: np.ndarray, size: tuple[int, int], settings: Settings = DEFAULTS
) -> Image.Image:
    """The blackout mask at the image's size: white where any label is above the threshold,
    then widened and feathered."""
    # Taking the highest label first and scaling once covers at least what scaling each does.
    highest = Image.fromarray(probabilities.max(axis=0).astype(np.float32))
    scaled = np.asarray(highest.resize(size, Image.Resampling.BILINEAR))
    mask = Image.fromarray(np.where(scaled > settings.threshold, 255, 0).astype(np.uint8))
    for _ in range(settings.dilate_pixels):
        mask = mask.filter(ImageFilter.MaxFilter(3))
    return mask.filter(ImageFilter.GaussianBlur(settings.feather_radius))


def redact(image: Image.Image, settings: Settings = DEFAULTS) -> Image.Image:
    """An upright RGB copy of the image with faces, tattoos and text filled with black."""
    image = ImageOps.exif_transpose(image).convert("RGB")
    mask = mask_from_probabilities(label_probabilities(image), image.size, settings)
    return Image.composite(Image.new("RGB", image.size), image, mask)
