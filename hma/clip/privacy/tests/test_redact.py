"""Tests for privacy.redact: the mask and blackout with stand-in probabilities, and the real
CLIPSeg model on the fixtures in hma/clip/fixtures/privacy."""

import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from privacy import redact

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "privacy"
OUTPUT = 352  # CLIPSeg's output size


def probabilities(**hot):
    """Zero everywhere except the given labels, each a (value, (left, top, right, bottom))
    box on CLIPSeg's 352x352 output."""
    probs = np.zeros((len(redact.LABELS), OUTPUT, OUTPUT), dtype=np.float32)
    for label, (value, (left, top, right, bottom)) in hot.items():
        probs[redact.LABELS.index(label), top:bottom, left:right] = value
    return probs


def mask_array(probs, size=(OUTPUT, OUTPUT), settings=redact.DEFAULTS):
    return np.asarray(redact.mask_from_probabilities(probs, size, settings))


class TestMask:
    def test_nothing_above_the_threshold_masks_nothing(self):
        threshold = redact.DEFAULTS.threshold
        assert mask_array(probabilities(face=(threshold, (0, 0, OUTPUT, OUTPUT)))).max() == 0

    def test_a_region_above_the_threshold_is_masked(self):
        mask = mask_array(probabilities(face=(0.31, (100, 100, 200, 200))))
        assert mask[150, 150] == 255
        assert mask[50, 50] == 0

    @pytest.mark.parametrize("label", redact.LABELS)
    def test_every_label_masks(self, label):
        assert mask_array(probabilities(**{label: (0.9, (100, 100, 200, 200))}))[150, 150] == 255

    def test_the_mask_is_widened_past_the_region_and_feathered(self):
        mask = mask_array(probabilities(text=(0.9, (100, 100, 200, 200))))
        # Fully black inside, fading across the edge (the blur starts inside the region and
        # runs past the 5-pixel widening), and clear beyond the blur.
        assert mask[150, 190] == 255
        assert 200 < mask[150, 199] < 255
        assert 0 < mask[150, 205] < 255
        assert mask[150, 225] == 0

    def test_the_settings_change_the_mask(self):
        probs = probabilities(face=(0.25, (100, 100, 200, 200)))
        assert mask_array(probs)[150, 150] == 0
        lower = redact.Settings(threshold=0.2)
        assert mask_array(probs, settings=lower)[150, 150] == 255
        # No widening and no blur: the mask ends at the region's edge.
        sharp = redact.Settings(threshold=0.2, dilate_pixels=0, feather_radius=0)
        assert mask_array(probs, settings=sharp)[150, 199] == 255
        assert mask_array(probs, settings=sharp)[150, 200] == 0

    def test_the_mask_is_scaled_to_the_image(self):
        mask = mask_array(probabilities(face=(0.9, (0, 0, 176, 352))), size=(800, 400))
        assert mask.shape == (400, 800)
        assert mask[200, 200] == 255
        assert mask[200, 700] == 0


@pytest.fixture
def left_half_is_a_face(monkeypatch):
    """CLIPSeg stand-in that finds a face in the left half of any image."""
    monkeypatch.setattr(
        redact, "label_probabilities", lambda image: probabilities(face=(0.9, (0, 0, 176, 352)))
    )


class TestRedact:
    def test_blacks_out_the_mask_and_keeps_the_rest(self, left_half_is_a_face):
        image = Image.new("RGB", (400, 200), (200, 120, 40))
        out = np.asarray(redact.redact(image))
        assert out.shape == (200, 400, 3)
        assert (out[:, :150] == 0).all()
        assert (out[:, 250:] == (200, 120, 40)).all()

    def test_does_not_change_the_image_it_is_given(self, left_half_is_a_face):
        image = Image.new("RGB", (100, 100), (255, 255, 255))
        redact.redact(image)
        assert image.getpixel((10, 10)) == (255, 255, 255)

    @pytest.mark.parametrize("mode", ["L", "RGBA", "P", "CMYK"])
    def test_any_mode_becomes_rgb(self, left_half_is_a_face, mode):
        assert redact.redact(Image.new(mode, (64, 64))).mode == "RGB"

    def test_the_exif_orientation_is_applied_first(self, monkeypatch):
        # Stored wide, shown tall (orientation 6 turns it a quarter clockwise).
        image = Image.new("RGB", (200, 100), (255, 255, 255))
        exif = image.getexif()
        exif[0x0112] = 6
        stored = io.BytesIO()
        image.save(stored, "JPEG", exif=exif)
        seen = []

        def model(image):
            seen.append(image.size)
            return probabilities(face=(0.9, (0, 0, 176, 352)))

        monkeypatch.setattr(redact, "label_probabilities", model)
        # The model must see the image as shown, or the mask lands in the wrong place.
        assert redact.redact(Image.open(stored)).size == (100, 200)
        assert seen == [(100, 200)]

    def test_a_failing_model_raises_instead_of_returning_the_image(self, monkeypatch):
        def broken(image):
            raise RuntimeError("model failed")

        monkeypatch.setattr(redact, "label_probabilities", broken)
        with pytest.raises(RuntimeError):
            redact.redact(Image.new("RGB", (64, 64)))


class TestSettings:
    def test_the_defaults_are_rescueboxs(self):
        assert redact.DEFAULTS == redact.Settings(threshold=0.3, dilate_pixels=5, feather_radius=5)

    def test_the_default_protocol_is_the_method_as_rescuebox_records_it(self):
        assert redact.DEFAULTS.protocol == "clipseg-blackout-v1:face,tattoo,text"

    def test_other_settings_are_recorded_in_the_protocol(self):
        settings = redact.Settings(threshold=0.2, dilate_pixels=10, feather_radius=2.5)
        assert settings.protocol == (
            "clipseg-blackout-v1:face,tattoo,text;threshold=0.2,dilate=10,feather=2.5"
        )

    def test_unset_or_empty_variables_keep_the_defaults(self, monkeypatch):
        monkeypatch.setenv("HMA_PRIVACY_THRESHOLD", " ")
        assert redact.Settings.from_env() == redact.DEFAULTS

    def test_reads_the_variables(self, monkeypatch):
        monkeypatch.setenv("HMA_PRIVACY_THRESHOLD", "0.25")
        monkeypatch.setenv("HMA_PRIVACY_DILATE_PIXELS", "8")
        monkeypatch.setenv("HMA_PRIVACY_FEATHER_RADIUS", "3")
        assert redact.Settings.from_env() == redact.Settings(0.25, 8, 3.0)

    @pytest.mark.parametrize(
        "name, value",
        [
            ("HMA_PRIVACY_THRESHOLD", "high"),
            ("HMA_PRIVACY_THRESHOLD", "0"),
            ("HMA_PRIVACY_THRESHOLD", "1"),
            ("HMA_PRIVACY_THRESHOLD", "nan"),
            ("HMA_PRIVACY_DILATE_PIXELS", "2.5"),
            ("HMA_PRIVACY_DILATE_PIXELS", "-1"),
            ("HMA_PRIVACY_FEATHER_RADIUS", "-1"),
            ("HMA_PRIVACY_FEATHER_RADIUS", "inf"),
        ],
    )
    def test_a_bad_value_is_an_error_naming_the_variable(self, monkeypatch, name, value):
        monkeypatch.setenv(name, value)
        with pytest.raises(ValueError, match=name):
            redact.Settings.from_env()


def black_share(image: Image.Image, box) -> float:
    """The share of the box's pixels that redaction turned black."""
    pixels = np.asarray(image.convert("L").crop(box))
    return float((pixels < 8).mean())


class TestRealModel:
    """The pinned CLIPSeg model with the default settings on the fixtures. Boxes are
    (left, top, right, bottom) in pixels; see hma/clip/fixtures/generate.py."""

    def test_the_face_and_tattoo_are_blacked_out_and_the_rest_kept(self):
        image = Image.open(FIXTURES / "rose-tattoo.jpg").convert("RGB")
        out = redact.redact(image)
        assert black_share(out, (330, 0, 440, 140)) > 0.95, "face"
        assert black_share(out, (90, 190, 125, 285)) > 0.95, "rose tattoo"
        for name, box in {
            "wall": (0, 0, 40, 331),
            "raised hand": (40, 0, 140, 100),
            "uniform": (200, 220, 500, 331),
        }.items():
            assert np.array_equal(np.asarray(out.crop(box)), np.asarray(image.crop(box))), name

    def test_the_sign_text_is_blacked_out_and_the_sky_is_kept(self):
        image = Image.open(FIXTURES / "sign.jpg")
        out = redact.redact(image)
        assert black_share(out, (60, 405, 452, 465)) > 0.9
        assert np.array_equal(
            np.asarray(out.crop((0, 0, 120, 120))),
            np.asarray(image.convert("RGB").crop((0, 0, 120, 120))),
        )
