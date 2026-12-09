"""From a video file to its key frames: sample, drop junk, drop duplicates, then cap.
Streams through the video; embeddings come from a function the caller passes in.
"""
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, List, Optional, Sequence

import numpy as np

from .dedupe import DedupeConfig, FrameDeduper, thin_evenly, thumbnail
from .frames import SamplingConfig, sample_frame_groups
from .quality import FrameQuality, QualityConfig, QualityReport, iter_selected_frames
from .settings import env_value

EmbedFn = Callable[[Sequence[np.ndarray]], Sequence[np.ndarray]]


@dataclass(frozen=True)
class PipelineConfig:
    """Settings of every step. max_frames: optional cap, None by default, applied after
    de-duplication.
    """

    sampling: SamplingConfig = field(default_factory=SamplingConfig)
    quality: QualityConfig = field(default_factory=QualityConfig)
    dedupe: DedupeConfig = field(default_factory=DedupeConfig)
    max_frames: Optional[int] = None
    embed_batch_size: int = 32

    def __post_init__(self):
        if self.max_frames is not None and self.max_frames < 1:
            raise ValueError("max_frames must be at least 1, or None for no cap")
        if self.embed_batch_size < 1:
            raise ValueError("embed_batch_size must be at least 1")

    @classmethod
    def from_env(cls) -> "PipelineConfig":
        """Settings from HMA_VIDEO_* variables; unset, empty or 0 HMA_VIDEO_MAX_FRAMES means no cap."""
        defaults = cls()
        return cls(
            sampling=SamplingConfig.from_env(),
            quality=QualityConfig.from_env(),
            dedupe=DedupeConfig.from_env(),
            max_frames=env_value("HMA_VIDEO_MAX_FRAMES", 0, int) or None,
            embed_batch_size=env_value("HMA_VIDEO_EMBED_BATCH_SIZE", defaults.embed_batch_size, int),
        )


@dataclass(frozen=True)
class KeptFrame:
    index: int  # frame number in the video
    seconds: float  # position in the video
    embedding: np.ndarray  # float32 vector from the embedding function
    quality: FrameQuality


@dataclass
class PipelineReport:
    """What happened to the candidate frames of one video."""

    quality: QualityReport = field(default_factory=QualityReport)
    pixel_duplicates: int = 0  # dropped before embedding because a thumbnail repeated
    embedding_duplicates: int = 0  # dropped after embedding because an embedding repeated
    thinned: int = 0  # dropped to stay within max_frames
    kept: int = 0

    @property
    def no_usable_frames(self) -> bool:
        """The video produced no frame at all: tell the user."""
        return self.kept == 0

    def summary(self) -> str:
        text = (
            f"{self.quality.summary()}; {self.pixel_duplicates} pixel and "
            f"{self.embedding_duplicates} embedding duplicates removed"
        )
        if self.thinned:
            text += f"; {self.thinned} thinned to the frame cap"
        return text + f"; {self.kept} frames kept"


@dataclass(frozen=True)
class VideoFrames:
    frames: List[KeptFrame]
    report: PipelineReport


class DeadlineExceeded(TimeoutError):
    """Selecting the frames took longer than the caller's deadline."""


def select_video_frames(
    path, embed: EmbedFn, config: Optional[PipelineConfig] = None, deadline: Optional[float] = None
) -> VideoFrames:
    """The key frames of a video with their embeddings, and a report of what was dropped.
    `deadline` (a time.monotonic() value) is checked between steps, not during one."""
    config = config or PipelineConfig.from_env()
    report = PipelineReport()
    deduper = FrameDeduper(config.dedupe)
    kept: List[KeptFrame] = []
    pending = []  # (index, seconds, quality, image) of frames waiting for their embeddings

    def check_deadline():
        if deadline is not None and time.monotonic() > deadline:
            raise DeadlineExceeded("selecting the video's frames took too long")

    def flush():
        if not pending:
            return
        check_deadline()
        vectors = embed([image for *_, image in pending])
        check_deadline()
        if len(vectors) != len(pending):
            raise ValueError(f"embed returned {len(vectors)} vectors for {len(pending)} frames")
        for (index, seconds, quality, _), vector in zip(pending, vectors):
            vector = np.asarray(vector, dtype=np.float32)
            if deduper.embedding_duplicate(vector):
                report.embedding_duplicates += 1
                continue
            kept.append(KeptFrame(index, seconds, vector, quality))
        pending.clear()

    def checked(groups):
        for group in groups:  # junk groups too, which yield no selected frame
            check_deadline()
            yield group

    check_deadline()  # the download may have used it up; scene detection reads the whole video
    groups = checked(sample_frame_groups(Path(path), config.sampling))  # detects scenes now
    for selected in iter_selected_frames(groups, config.quality, report.quality):
        if deduper.pixel_duplicate(thumbnail(selected.frame.image, config.dedupe.thumbnail_size)):
            report.pixel_duplicates += 1
            continue
        frame = selected.frame
        pending.append((frame.index, frame.seconds, selected.quality, frame.image))
        if len(pending) >= config.embed_batch_size:
            flush()
    flush()

    frames = thin_evenly(kept, config.max_frames)
    report.thinned = len(kept) - len(frames)
    report.kept = len(frames)
    return VideoFrames(frames=frames, report=report)
