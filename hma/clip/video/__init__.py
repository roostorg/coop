"""Key frames of a video, embedded with CLIP, for semantic video matching.

A video becomes a small set of distinct key frames: candidate frames are taken at scene cuts
and at most every second within a scene (frames.py), junk frames are dropped (quality.py),
near-duplicates are removed (dedupe.py), and the result can be thinned to a cap
(pipeline.py). routes.py serves this from HMA as /v/frames, with each frame embedded by the
same CLIP model HMA uses for images (clip_float).

The defaults were measured on real and synthetic clips in the evaluation this code comes
from: https://github.com/UMass-Rescue/2025-project-roost-evaluation/blob/main/hma/video/docs/FRAME_SELECTION.md
"""
