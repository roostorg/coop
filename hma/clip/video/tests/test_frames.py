"""Tests for video.frames, using small synthetic videos generated on the fly.

Each video is a sequence of flat colour blocks, so a scene cut is an unambiguous
colour change and the expected frame positions can be worked out by hand.
"""

import inspect
import random

import cv2
import numpy as np
import pytest

from video.frames import (
    SamplingConfig,
    UnreadableVideoError,
    candidate_frame_groups,
    detect_scenes,
    iter_frame_groups,
    iter_frames,
    probe_video,
    sample_frame_groups,
)
from video_testing import write_video

RED = (0, 0, 255)  # BGR
BLUE = (255, 0, 0)
GREEN = (0, 255, 0)
FPS = 10
SIZE = (64, 48)  # width, height


def make_video(path, segments, fps=FPS, size=SIZE):
    """Write a video made of (bgr_colour, frame_count) blocks and return its path as a string."""
    frames = []
    for colour, count in segments:
        frames.extend([np.full((size[1], size[0], 3), colour, np.uint8)] * count)
    return write_video(path, frames, fps)


ZERO_WINDOW = SamplingConfig(candidate_window_seconds=0)


def sampled(path, config=None):
    """The frames of every group of sample_frame_groups, flattened."""
    return [frame for group in sample_frame_groups(path, config) for frame in group]


@pytest.fixture
def two_scenes(tmp_path):
    """3 s of red then 3 s of blue at 10 fps: 60 frames, one cut at frame 30."""
    return make_video(tmp_path / "two.avi", [(RED, 30), (BLUE, 30)])


class TestEnvironment:
    def test_opencv_is_older_than_4_14(self):
        # PySceneDetect 0.7.3 crashes on OpenCV 4.14 and 5.0 (NaN video position at the end of
        # the stream); 4.13 works. See the pin in ../Dockerfile before raising this.
        major, minor = (int(part) for part in cv2.__version__.split(".")[:2])
        assert (major, minor) < (4, 14)


class TestSamplingConfig:
    def test_defaults(self):
        config = SamplingConfig()
        assert (config.scene_detector, config.scene_threshold) == ("adaptive", None)
        assert (config.min_scene_seconds, config.max_frame_gap_seconds) == (1.0, 1.0)
        assert config.candidate_window_seconds == 0.25

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"scene_detector": "histogram"},
            {"min_scene_seconds": 0},
            {"max_frame_gap_seconds": -1},
            {"candidate_window_seconds": -0.1},
        ],
    )
    def test_rejects_invalid_values(self, kwargs):
        with pytest.raises(ValueError):
            SamplingConfig(**kwargs)

    def test_from_env_reads_every_setting(self, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_SCENE_DETECTOR", "Adaptive")
        monkeypatch.setenv("HMA_VIDEO_SCENE_THRESHOLD", "4.5")
        monkeypatch.setenv("HMA_VIDEO_MIN_SCENE_SECONDS", "0.5")
        monkeypatch.setenv("HMA_VIDEO_MAX_FRAME_GAP_SECONDS", "2")
        monkeypatch.setenv("HMA_VIDEO_CANDIDATE_WINDOW_SECONDS", "0.5")
        assert SamplingConfig.from_env() == SamplingConfig("adaptive", 4.5, 0.5, 2.0, 0.5)

    def test_from_env_ignores_unset_and_empty_values(self, monkeypatch):
        for name in (
            "HMA_VIDEO_SCENE_DETECTOR",
            "HMA_VIDEO_MIN_SCENE_SECONDS",
            "HMA_VIDEO_MAX_FRAME_GAP_SECONDS",
            "HMA_VIDEO_CANDIDATE_WINDOW_SECONDS",
        ):
            monkeypatch.delenv(name, raising=False)
        monkeypatch.setenv("HMA_VIDEO_SCENE_THRESHOLD", "  ")
        assert SamplingConfig.from_env() == SamplingConfig()

    def test_from_env_rejects_a_bad_detector(self, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_SCENE_DETECTOR", "nope")
        with pytest.raises(ValueError):
            SamplingConfig.from_env()


class TestProbe:
    def test_reads_rate_and_count(self, tmp_path):
        info = probe_video(make_video(tmp_path / "v.avi", [(RED, 30)]))
        assert info.fps == pytest.approx(FPS)
        assert info.frame_count == 30

    def test_missing_file(self, tmp_path):
        with pytest.raises(UnreadableVideoError):
            probe_video(tmp_path / "missing.avi")

    def test_file_that_is_not_a_video(self, tmp_path):
        bogus = tmp_path / "bogus.avi"
        bogus.write_text("this is not a video")
        with pytest.raises(UnreadableVideoError):
            probe_video(bogus)


def midpoints(scenes, fps, max_frame_gap_seconds):
    """The midpoint of every slice: the candidate groups with no window around them."""
    return [group[0] for group in candidate_frame_groups(scenes, fps, max_frame_gap_seconds, 0.0)]


class TestMidpoints:
    def test_three_second_scene_gets_three_midpoints(self):
        assert midpoints([(0, 18)], fps=6, max_frame_gap_seconds=1.0) == [3, 9, 15]

    def test_scene_shorter_than_the_gap_gets_its_midpoint(self):
        assert midpoints([(0, 2)], fps=10, max_frame_gap_seconds=1.0) == [1]
        assert midpoints([(40, 43)], fps=10, max_frame_gap_seconds=1.0) == [41]

    def test_each_scene_is_sampled_on_its_own(self):
        assert midpoints([(0, 30), (30, 60)], 10, 1.0) == [5, 15, 25, 35, 45, 55]

    def test_a_larger_gap_gives_fewer_frames(self):
        assert midpoints([(0, 30)], fps=10, max_frame_gap_seconds=2.0) == [7, 22]

    def test_just_over_a_multiple_of_the_gap_adds_a_slice(self):
        assert len(midpoints([(0, 31)], fps=10, max_frame_gap_seconds=1.0)) == 4

    def test_empty_and_inverted_scenes_are_skipped(self):
        assert midpoints([(5, 5), (9, 3)], 10, 1.0) == []

    def test_indices_are_sorted_unique_and_inside_their_scene(self):
        rng = random.Random(0)
        for _ in range(200):
            starts = sorted(rng.sample(range(0, 5000), 4))
            scenes = [(s, s + rng.randint(1, 400)) for s in starts]
            scenes = [(s, min(e, nxt)) for (s, e), nxt in zip(scenes, starts[1:] + [10**9])]
            gap = rng.choice([0.5, 1.0, 2.5])
            indices = midpoints(scenes, rng.choice([6, 24, 29.97]), gap)
            assert indices == sorted(set(indices))
            for index in indices:
                assert any(s <= index < e for s, e in scenes)
            # every scene gets at least one frame
            for s, e in scenes:
                assert any(s <= i < e for i in indices)


class TestCandidateFrameGroups:
    def test_each_slice_gets_its_midpoint_and_the_frames_around_it(self):
        groups = candidate_frame_groups([(0, 30)], fps=10, max_frame_gap_seconds=1.0, window_seconds=0.2)
        assert groups == [[3, 4, 5, 6, 7], [13, 14, 15, 16, 17], [23, 24, 25, 26, 27]]

    def test_a_window_of_zero_is_the_midpoints_alone(self):
        assert candidate_frame_groups([(0, 30)], 10, 1.0, 0.0) == [[5], [15], [25]]

    def test_a_group_never_leaves_its_slice(self):
        groups = candidate_frame_groups([(0, 30)], fps=10, max_frame_gap_seconds=1.0, window_seconds=10)
        assert groups == [list(range(0, 10)), list(range(10, 20)), list(range(20, 30))]

    def test_a_short_scene_is_one_group_inside_the_scene(self):
        assert candidate_frame_groups([(0, 2)], fps=10, max_frame_gap_seconds=1.0, window_seconds=0.25) == [[0, 1]]
        assert candidate_frame_groups([(40, 43)], 10, 1.0, 0.1) == [[40, 41, 42]]

    def test_groups_are_disjoint_ordered_and_contain_the_midpoint(self):
        rng = random.Random(1)
        for _ in range(100):
            start = rng.randint(0, 1000)
            scenes = [(start, start + rng.randint(1, 500))]
            fps, gap, window = rng.choice([6, 24, 29.97]), rng.choice([0.5, 1.0, 2.5]), rng.choice([0, 0.25, 1.0])
            groups = candidate_frame_groups(scenes, fps, gap, window)
            flat = [i for g in groups for i in g]
            assert flat == sorted(set(flat))
            mids = midpoints(scenes, fps, gap)
            assert [m in g for m, g in zip(mids, groups)] == [True] * len(groups)

    def test_never_more_slices_than_frames(self):
        groups = candidate_frame_groups([(0, 3)], fps=6, max_frame_gap_seconds=0.01, window_seconds=0)
        assert groups == [[0], [1], [2]]


class TestDetectScenes:
    def test_a_hard_cut_is_found(self, two_scenes):
        info = probe_video(two_scenes)
        scenes = detect_scenes(two_scenes, info, SamplingConfig())
        assert len(scenes) == 2
        assert scenes[0][0] == 0 and scenes[-1][1] == 60
        assert abs(scenes[0][1] - 30) <= 1 and scenes[0][1] == scenes[1][0]

    def test_content_detector_also_finds_a_hard_cut(self, two_scenes):
        scenes = detect_scenes(two_scenes, probe_video(two_scenes), SamplingConfig(scene_detector="content"))
        assert len(scenes) == 2

    @pytest.mark.parametrize(
        "detector, class_name, option, expected",
        [("adaptive", "AdaptiveDetector", "adaptive_threshold", 2.0), ("content", "ContentDetector", "threshold", 27.0)],
    )
    def test_each_detector_gets_its_own_default_threshold(self, two_scenes, monkeypatch, detector, class_name, option, expected):
        import scenedetect

        seen = {}
        real = getattr(scenedetect, class_name)

        def spy(**kwargs):
            seen.update(kwargs)
            return real(**kwargs)

        monkeypatch.setattr(scenedetect, class_name, spy)
        detect_scenes(two_scenes, probe_video(two_scenes), SamplingConfig(scene_detector=detector))
        assert seen[option] == expected
        assert seen["min_scene_len"] == 10  # 1.0 s at 10 fps

    def test_an_explicit_threshold_overrides_the_default(self, two_scenes, monkeypatch):
        import scenedetect

        seen = {}
        real = scenedetect.AdaptiveDetector
        monkeypatch.setattr(scenedetect, "AdaptiveDetector", lambda **kw: (seen.update(kw), real(**kw))[1])
        detect_scenes(two_scenes, probe_video(two_scenes), SamplingConfig(scene_threshold=3.5))
        assert seen["adaptive_threshold"] == 3.5

    def test_no_cut_is_one_scene(self, tmp_path):
        path = make_video(tmp_path / "still.avi", [(RED, 30)])
        assert detect_scenes(path, probe_video(path), SamplingConfig()) == [(0, 30)]

    def test_detector_none_is_one_scene_without_scenedetect(self, two_scenes):
        scenes = detect_scenes(two_scenes, probe_video(two_scenes), SamplingConfig(scene_detector="none"))
        assert scenes == [(0, 60)]

    def test_a_high_threshold_suppresses_the_cut(self, two_scenes):
        scenes = detect_scenes(two_scenes, probe_video(two_scenes), SamplingConfig(scene_threshold=1000.0))
        assert scenes == [(0, 60)]

    def test_a_cut_inside_the_minimum_scene_length_is_ignored(self, tmp_path):
        # red lasts 0.5 s, shorter than the 1.0 s minimum, so the red-to-blue cut does not split
        path = make_video(tmp_path / "short_first.avi", [(RED, 5), (BLUE, 25)])
        assert len(detect_scenes(path, probe_video(path), SamplingConfig(min_scene_seconds=1.0))) == 1
        assert len(detect_scenes(path, probe_video(path), SamplingConfig(min_scene_seconds=0.3))) == 2


class TestIterFrames:
    def test_yields_the_requested_frames_lazily_and_in_order(self, two_scenes):
        frames = iter_frames(two_scenes, [45, 5, 5, 25], FPS)
        assert inspect.isgenerator(frames)
        got = list(frames)
        assert [f.index for f in got] == [5, 25, 45]
        assert [f.seconds for f in got] == pytest.approx([0.5, 2.5, 4.5])
        assert got[0].image.shape == (SIZE[1], SIZE[0], 3)

    def test_frames_have_the_colour_of_their_scene(self, two_scenes):
        red_frame, blue_frame = (f.image for f in iter_frames(two_scenes, [10, 50], FPS))
        assert red_frame[..., 2].mean() > 200 and red_frame[..., 0].mean() < 60  # BGR
        assert blue_frame[..., 0].mean() > 200 and blue_frame[..., 2].mean() < 60

    def test_indices_past_the_end_are_dropped(self, two_scenes):
        assert [f.index for f in iter_frames(two_scenes, [5, 500], FPS)] == [5]

    def test_unreadable_file(self, tmp_path):
        with pytest.raises(ValueError):
            list(iter_frames(tmp_path / "missing.avi", [0], FPS))


class TestIterFrameGroups:
    def test_yields_one_list_of_frames_per_group(self, two_scenes):
        groups = [[4, 5, 6], [14, 15], [54]]
        got = list(iter_frame_groups(two_scenes, groups, FPS))
        assert [[f.index for f in g] for g in got] == groups

    def test_a_group_past_the_end_is_skipped_and_a_partial_group_is_kept(self, two_scenes):
        got = list(iter_frame_groups(two_scenes, [[5], [58, 59, 60, 61], [500, 501]], FPS))
        assert [[f.index for f in g] for g in got] == [[5], [58, 59]]

    def test_decoding_is_lazy(self, two_scenes):
        assert inspect.isgenerator(iter_frame_groups(two_scenes, [[5]], FPS))


class TestSampleFrameGroups:
    def test_groups_follow_the_scenes_and_the_window(self, two_scenes):
        config = SamplingConfig(candidate_window_seconds=0.1)
        groups = list(sample_frame_groups(two_scenes, config))
        assert [[f.index for f in g] for g in groups] == [
            [4, 5, 6], [14, 15, 16], [24, 25, 26], [34, 35, 36], [44, 45, 46], [54, 55, 56]
        ]

    def test_a_zero_window_samples_the_midpoints_alone(self, two_scenes):
        groups = list(sample_frame_groups(two_scenes, ZERO_WINDOW))
        assert [[f.index for f in g] for g in groups] == [[5], [15], [25], [35], [45], [55]]
        assert all(f.image[..., 2].mean() > 150 for g in groups[:3] for f in g)  # red scene
        assert all(f.image[..., 0].mean() > 150 for g in groups[3:] for f in g)  # blue scene

    def test_detector_none_samples_uniformly(self, tmp_path):
        path = make_video(tmp_path / "three.avi", [(RED, 20), (BLUE, 20), (GREEN, 20)])
        config = SamplingConfig(scene_detector="none", max_frame_gap_seconds=2.0, candidate_window_seconds=0)
        assert [f.index for f in sampled(path, config)] == [10, 30, 50]

    def test_uses_the_environment_when_no_config_is_given(self, two_scenes, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_SCENE_DETECTOR", "none")
        monkeypatch.setenv("HMA_VIDEO_MAX_FRAME_GAP_SECONDS", "3")
        monkeypatch.setenv("HMA_VIDEO_CANDIDATE_WINDOW_SECONDS", "0")
        assert [f.index for f in sampled(two_scenes)] == [15, 45]

    def test_a_short_clip_gets_its_frames(self, tmp_path):
        # like the 3 s, 6 fps series clips: one scene, three slices
        path = make_video(tmp_path / "clip.avi", [(GREEN, 18)], fps=6)
        assert [f.index for f in sampled(path, ZERO_WINDOW)] == [3, 9, 15]

    def test_unreadable_file(self, tmp_path):
        with pytest.raises(ValueError):
            sample_frame_groups(tmp_path / "missing.avi", SamplingConfig())
