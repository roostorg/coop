"""Makes the video package importable when pytest runs these tests from hma/clip, and keeps
HMA_VIDEO_* settings from the shell out of the tests."""

import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))


@pytest.fixture(autouse=True)
def no_video_settings(monkeypatch):
    """Ignore HMA_VIDEO_* settings from the shell, so every test starts from the defaults."""
    for name in [name for name in os.environ if name.startswith("HMA_VIDEO_")]:
        monkeypatch.delenv(name)
