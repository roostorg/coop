"""Drop near-duplicate frames (by thumbnail before embedding, then by embedding) and thin
what is left evenly if a cap is set.
"""
from dataclasses import dataclass
from typing import List, Optional, Sequence, TypeVar

import cv2
import numpy as np

from .settings import env_value

T = TypeVar("T")


@dataclass(frozen=True)
class DedupeConfig:
    """Duplicate thresholds: thumbnail pixel difference and embedding cosine distance."""

    pixel_diff_max: float = 2.0
    embedding_distance_max: float = 0.02
    thumbnail_size: int = 16

    def __post_init__(self):
        if self.pixel_diff_max < 0 or self.embedding_distance_max < 0:
            raise ValueError("dedupe thresholds must not be negative")
        if self.thumbnail_size < 2:
            raise ValueError("thumbnail_size must be at least 2")

    @classmethod
    def from_env(cls) -> "DedupeConfig":
        """Settings from HMA_VIDEO_* variables; unset or empty keeps the default."""
        defaults = cls()
        return cls(
            pixel_diff_max=env_value("HMA_VIDEO_DEDUPE_PIXEL_DIFF_MAX", defaults.pixel_diff_max),
            embedding_distance_max=env_value("HMA_VIDEO_DEDUPE_EMBEDDING_DISTANCE_MAX", defaults.embedding_distance_max),
        )


def thumbnail(image: np.ndarray, size: int = 16) -> np.ndarray:
    """A flattened size x size grayscale copy of a BGR frame, as float32."""
    gray = image if image.ndim == 2 else cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    return cv2.resize(gray, (size, size), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()


class _Rows:
    """A growing set of equal-length vectors that can be compared with a new one in one step."""

    def __init__(self):
        self._data: Optional[np.ndarray] = None
        self._count = 0

    def add(self, row: np.ndarray) -> None:
        if self._data is None:
            self._data = np.empty((16, row.shape[0]), dtype=np.float32)
        elif self._count == len(self._data):
            self._data = np.concatenate([self._data, np.empty_like(self._data)])
        self._data[self._count] = row
        self._count += 1

    @property
    def rows(self) -> np.ndarray:
        return self._data[: self._count]

    def __len__(self) -> int:
        return self._count


class FrameDeduper:
    """Decides, frame by frame in video order, which frames repeat an earlier one."""

    def __init__(self, config: Optional[DedupeConfig] = None):
        self.config = config or DedupeConfig()
        self._thumbnails = _Rows()
        self._embeddings = _Rows()

    def pixel_duplicate(self, thumb: np.ndarray) -> bool:
        """True if a frame already seen looks almost the same; otherwise remembers this one."""
        thumb = np.asarray(thumb, dtype=np.float32)
        if len(self._thumbnails):
            closest = np.abs(self._thumbnails.rows - thumb).mean(axis=1).min()
            if closest < self.config.pixel_diff_max:
                return True
        self._thumbnails.add(thumb)
        return False

    def embedding_duplicate(self, embedding: np.ndarray) -> bool:
        """True if a kept frame's embedding is closer than the threshold; otherwise keeps this one."""
        vector = np.asarray(embedding, dtype=np.float32).ravel()
        norm = np.linalg.norm(vector)
        if norm == 0:
            raise ValueError("cannot compare a zero embedding")
        vector = vector / norm
        if len(self._embeddings):
            closest = 1.0 - float((self._embeddings.rows @ vector).max())
            if closest < self.config.embedding_distance_max:
                return True
        self._embeddings.add(vector)
        return False


def thin_evenly(items: Sequence[T], max_items: Optional[int]) -> List[T]:
    """At most max_items of `items`, spread evenly and including both ends; None means all."""
    if max_items is None or len(items) <= max_items:
        return list(items)
    if max_items < 1:
        raise ValueError("max_items must be at least 1, or None for no cap")
    if max_items == 1:
        return [items[len(items) // 2]]
    positions = np.linspace(0, len(items) - 1, max_items).round().astype(int)
    return [items[i] for i in positions]
