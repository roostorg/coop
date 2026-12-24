"""Drop junk frames (flat, colour bars, blurry) and keep the sharpest usable frame of each
slice. Measured on a small grayscale copy of fixed width, so the frame's resolution does not
matter, though its aspect ratio still affects the bars measure for mostly flat frames.
"""
from collections import Counter
from dataclasses import dataclass, field
from typing import Iterable, Iterator, Optional, Sequence, Tuple

import cv2
import numpy as np

from .settings import env_value
from .frames import SampledFrame

FLAT = "flat"
BARS = "bars"
BLURRY = "blurry"


@dataclass(frozen=True)
class QualityConfig:
    """Junk thresholds, measured on a gray copy analysis_width pixels wide (0-255)."""

    analysis_width: int = 256
    flat_std_max: float = 5.0
    bars_row_diff_max: float = 0.7
    blur_min: float = 20.0

    def __post_init__(self):
        if self.analysis_width < 8:
            raise ValueError("analysis_width must be at least 8")
        for name in ("flat_std_max", "bars_row_diff_max", "blur_min"):
            if getattr(self, name) < 0:
                raise ValueError(f"{name} must not be negative")

    @classmethod
    def from_env(cls) -> "QualityConfig":
        """Settings from HMA_VIDEO_* variables; unset or empty keeps the default."""
        defaults = cls()
        return cls(
            analysis_width=env_value("HMA_VIDEO_QUALITY_ANALYSIS_WIDTH", defaults.analysis_width, int),
            flat_std_max=env_value("HMA_VIDEO_FLAT_STD_MAX", defaults.flat_std_max),
            bars_row_diff_max=env_value("HMA_VIDEO_BARS_ROW_DIFF_MAX", defaults.bars_row_diff_max),
            blur_min=env_value("HMA_VIDEO_BLUR_MIN", defaults.blur_min),
        )


@dataclass(frozen=True)
class FrameQuality:
    luma_std: float  # spread of brightness; ~0 for black, white or a solid colour
    row_diff: float  # mean absolute difference between adjacent rows; ~0 for vertical bars
    sharpness: float  # variance of the Laplacian; low for blur and for flat frames
    reasons: Tuple[str, ...]  # why the frame is junk, empty when it is usable

    @property
    def junk(self) -> bool:
        return bool(self.reasons)


def measure_frame(image: np.ndarray, analysis_width: int = 256) -> Tuple[float, float, float]:
    """(luma_std, row_diff, sharpness) of a BGR frame, measured on a small grayscale copy."""
    gray = image if image.ndim == 2 else cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape[:2]
    if width != analysis_width:
        new_height = max(2, round(height * analysis_width / width))
        gray = cv2.resize(gray, (analysis_width, new_height), interpolation=cv2.INTER_AREA)
    gray = gray.astype(np.float32)
    luma_std = float(gray.std())
    row_diff = float(np.abs(np.diff(gray, axis=0)).mean())
    sharpness = float(cv2.Laplacian(gray, cv2.CV_32F).var())
    return luma_std, row_diff, sharpness


def assess_frame(image: np.ndarray, config: Optional[QualityConfig] = None) -> FrameQuality:
    """Measure a frame and say why it is junk, if it is."""
    config = config or QualityConfig()
    luma_std, row_diff, sharpness = measure_frame(image, config.analysis_width)
    reasons = []
    if luma_std < config.flat_std_max:
        reasons.append(FLAT)
    elif row_diff < config.bars_row_diff_max:
        reasons.append(BARS)
    if sharpness < config.blur_min and FLAT not in reasons:
        reasons.append(BLURRY)
    return FrameQuality(luma_std, row_diff, sharpness, tuple(reasons))


@dataclass(frozen=True)
class SelectedFrame:
    frame: SampledFrame
    quality: FrameQuality


@dataclass
class QualityReport:
    """What the selection did, so a run can say how many frames it threw away and why."""

    slices: int = 0
    frames_assessed: int = 0
    junk_frames: Counter = field(default_factory=Counter)  # reason -> frames with that reason
    slices_dropped: int = 0  # slices where every candidate was junk

    @property
    def no_usable_frames(self) -> bool:
        """Every slice was junk, so the video has nothing to index."""
        return self.slices > 0 and self.slices_dropped == self.slices

    def summary(self) -> str:
        reasons = ", ".join(f"{n} {r}" for r, n in sorted(self.junk_frames.items())) or "none"
        text = (
            f"{self.slices} slices, {self.frames_assessed} frames assessed, junk: {reasons}; "
            f"{self.slices_dropped} slices dropped"
        )
        return text + "; NO USABLE FRAMES" if self.no_usable_frames else text


def iter_selected_frames(
    groups: Iterable[Sequence[SampledFrame]],
    config: Optional[QualityConfig] = None,
    report: Optional[QualityReport] = None,
) -> Iterator[SelectedFrame]:
    """The sharpest usable frame of each group; all-junk groups are counted in `report`."""
    config = config or QualityConfig()
    report = report if report is not None else QualityReport()

    for group in groups:
        report.slices += 1
        best: Optional[SelectedFrame] = None
        for frame in group:
            quality = assess_frame(frame.image, config)
            report.frames_assessed += 1
            report.junk_frames.update(quality.reasons)
            if not quality.junk and (best is None or quality.sharpness > best.quality.sharpness):
                best = SelectedFrame(frame, quality)
        if best is None:
            report.slices_dropped += 1
        else:
            yield best
