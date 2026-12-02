"""Tests for video.settings."""

import pytest

from video.settings import env_value


def test_unset_or_empty_keeps_the_default(monkeypatch):
    monkeypatch.delenv("HMA_VIDEO_TEST", raising=False)
    assert env_value("HMA_VIDEO_TEST", 7) == 7
    monkeypatch.setenv("HMA_VIDEO_TEST", "  ")
    assert env_value("HMA_VIDEO_TEST", 7) == 7


def test_converts_the_value(monkeypatch):
    monkeypatch.setenv("HMA_VIDEO_TEST", "2.5")
    assert env_value("HMA_VIDEO_TEST", 1.0) == 2.5
    assert env_value("HMA_VIDEO_TEST", "x", str) == "2.5"


def test_a_malformed_value_names_the_variable(monkeypatch):
    monkeypatch.setenv("HMA_VIDEO_TEST", "soon")
    with pytest.raises(ValueError, match="HMA_VIDEO_TEST"):
        env_value("HMA_VIDEO_TEST", 1.0)
    with pytest.raises(ValueError, match="HMA_VIDEO_TEST"):
        env_value("HMA_VIDEO_TEST", 1, int)


@pytest.mark.parametrize("value", ["nan", "inf", "-inf"])
def test_a_number_that_is_not_finite_is_refused(monkeypatch, value):
    monkeypatch.setenv("HMA_VIDEO_TEST", value)
    with pytest.raises(ValueError, match="finite"):
        env_value("HMA_VIDEO_TEST", 1.0)
