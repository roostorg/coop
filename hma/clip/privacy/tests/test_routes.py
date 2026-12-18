"""Tests for privacy.routes on a bare Flask app, with a stand-in redaction, stand-in hashers
and fetches served from memory."""

import inspect
import io
from types import SimpleNamespace

import pytest
import requests
from flask import Flask
from PIL import Image

from privacy import routes
from privacy.redact import DEFAULTS, Settings


def image_bytes(color=(200, 120, 40), size=(64, 64), fmt="PNG"):
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, fmt)
    return out.getvalue()


class FakeHasher:
    """Hashes a file as the colour of its top-left pixel, so tests can see what was hashed."""

    @classmethod
    def hash_from_file(cls, path):
        red, green, blue = Image.open(path).convert("RGB").getpixel((0, 0))
        return f"{red:02x}{green:02x}{blue:02x}"


class FakeBanks:
    def __init__(self):
        self.added = []

    def get_bank(self, name):
        return SimpleNamespace(name=name) if name == "PRIVATE" else None

    def add(self, bank, hashes, metadata):
        self.added.append(
            (bank.name, hashes, metadata.model_dump(by_alias=True, exclude_none=True))
        )
        return {"id": len(self.added), "signals": hashes}


@pytest.fixture(autouse=True)
def stand_ins(monkeypatch):
    """Redaction turns the image black; the hashers are FakeHasher; banks are in memory."""
    from threatexchange.signal_type.signal_base import FileHasher

    hasher = type("Hasher", (FakeHasher, FileHasher), {})
    not_a_file_hasher = type("NotAFileHasher", (), {})

    def black(image, settings):
        black.settings = settings
        return Image.new("RGB", image.size)

    monkeypatch.setattr(routes, "redact", black)
    storage = SimpleNamespace(
        get_enabled_signal_types_for_content_type=lambda content_type: {
            "pdq": hasher,
            "clip_float": hasher,
            "text_only": not_a_file_hasher,
        }
    )
    monkeypatch.setattr("OpenMediaMatch.persistence.get_storage", lambda: storage)
    banks = FakeBanks()
    banks.redact = black
    monkeypatch.setattr(routes, "get_bank", banks.get_bank)
    monkeypatch.setattr(routes, "add_to_bank", banks.add)
    return banks


@pytest.fixture(autouse=True)
def no_privacy_settings(monkeypatch):
    """Ignore HMA_PRIVACY_* settings from the shell, so every test starts from the defaults."""
    for name in [
        "HMA_PRIVACY_THRESHOLD",
        "HMA_PRIVACY_DILATE_PIXELS",
        "HMA_PRIVACY_FEATHER_RADIUS",
    ]:
        monkeypatch.delenv(name, raising=False)


def make_app(**config):
    app = Flask(__name__)
    app.config.update(
        {"ROLE_HASHER": True, "ROLE_CURATOR": True, "ALLOWED_HOSTNAMES": set(), **config}
    )
    routes.register(app)
    return app


@pytest.fixture
def client():
    return make_app().test_client()


def upload(client, path, data, field="photo", **form):
    return client.post(
        path,
        data={field: (io.BytesIO(data), "i.png"), **form},
        content_type="multipart/form-data",
    )


class FakeResponse:
    def __init__(self, body=b"", status=200, headers=None):
        self.body, self.status_code, self.headers = body, status, headers or {}

    @property
    def ok(self):
        return self.status_code < 400

    @property
    def is_redirect(self):
        return self.status_code in (301, 302, 303, 307, 308) and "location" in self.headers

    def iter_content(self, size):
        for start in range(0, len(self.body), size):
            yield self.body[start : start + size]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def fetches(monkeypatch):
    """Serves the responses queued in `fetches.responses`, and records the URLs fetched."""

    class Fetches:
        def __init__(self):
            self.responses, self.urls = [], []

        def get(self, url, **kwargs):
            assert kwargs["allow_redirects"] is False and kwargs["stream"] is True
            self.urls.append(url)
            response = self.responses.pop(0)
            if isinstance(response, Exception):
                raise response
            return response

    fake = Fetches()
    monkeypatch.setattr(routes.requests, "get", fake.get)
    return fake


class TestRegister:
    def test_a_bad_setting_stops_hma_from_starting(self, monkeypatch):
        monkeypatch.setenv("HMA_PRIVACY_THRESHOLD", "2")
        with pytest.raises(ValueError, match="HMA_PRIVACY_THRESHOLD"):
            make_app()

    def test_hashing_is_only_served_when_hma_hashes(self):
        client = make_app(ROLE_HASHER=False).test_client()
        assert upload(client, "/p/hash", image_bytes()).status_code == 404

    def test_banking_is_only_served_when_hma_curates(self):
        client = make_app(ROLE_CURATOR=False).test_client()
        assert upload(client, "/p/bank/PRIVATE", image_bytes()).status_code == 404


class TestHash:
    def test_returns_only_the_embedding_of_the_redacted_image(self, client):
        response = upload(client, "/p/hash", image_bytes())
        assert response.status_code == 200
        # Black, not the uploaded orange: the hasher saw the redacted image. PDQ is left to
        # /h/hash, which hashes the original.
        assert response.get_json() == {"clip_float": "000000"}

    def test_redacts_with_the_default_settings(self, client, stand_ins):
        upload(client, "/p/hash", image_bytes())
        assert stand_ins.redact.settings == DEFAULTS

    def test_a_failed_redaction_hashes_nothing(self, client, monkeypatch):
        def broken(image, settings):
            raise RuntimeError("model failed")

        monkeypatch.setattr(routes, "redact", broken)
        response = upload(client, "/p/hash", image_bytes())
        assert response.status_code == 500
        # JSON, like the other errors, without the exception's details.
        assert "message" in response.get_json()
        assert "model failed" not in response.get_data(as_text=True)

    def test_a_missing_image_is_a_bad_request(self, client):
        response = client.post("/p/hash", data={}, content_type="multipart/form-data")
        assert response.status_code == 400
        assert "photo" in response.get_json()["message"]

    def test_another_field_is_a_bad_request(self, client):
        assert upload(client, "/p/hash", image_bytes(), field="video").status_code == 400

    def test_two_images_are_a_bad_request(self, client):
        response = client.post(
            "/p/hash",
            data={
                "photo": [
                    (io.BytesIO(image_bytes()), "a.png"),
                    (io.BytesIO(image_bytes()), "b.png"),
                ]
            },
            content_type="multipart/form-data",
        )
        assert response.status_code == 400

    def test_a_file_that_is_not_an_image_is_a_bad_request(self, client):
        response = upload(client, "/p/hash", b"not an image")
        assert response.status_code == 400
        assert response.get_json() == {"message": "The file is not a readable image"}

    def test_a_cut_off_image_is_a_bad_request(self, client):
        assert upload(client, "/p/hash", image_bytes(fmt="JPEG")[:200]).status_code == 400

    def test_an_upload_over_the_limit_is_too_large(self):
        client = make_app(MAX_REMOTE_FILE_SIZE=1000).test_client()
        assert upload(client, "/p/hash", image_bytes(size=(400, 400), fmt="BMP")).status_code == 413

    def test_too_many_pixels_is_too_large(self, client, monkeypatch):
        monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100)
        assert upload(client, "/p/hash", image_bytes(size=(64, 64))).status_code == 413


class TestUrl:
    def test_hashes_the_image_at_the_url(self, client, fetches):
        fetches.responses = [FakeResponse(image_bytes())]
        response = client.get("/p/hash?url=https://example.com/a.png")
        assert response.status_code == 200
        assert response.get_json()["clip_float"] == "000000"
        assert fetches.urls == ["https://example.com/a.png"]

    def test_follows_redirects_checking_each_hop(self, client, fetches):
        fetches.responses = [
            FakeResponse(status=302, headers={"location": "/b.png"}),
            FakeResponse(image_bytes()),
        ]
        assert client.get("/p/hash?url=https://example.com/a.png").status_code == 200
        assert fetches.urls == ["https://example.com/a.png", "https://example.com/b.png"]

    def test_a_redirect_to_a_host_off_the_allowlist_is_refused(self, fetches):
        client = make_app(ALLOWED_HOSTNAMES={"example.com"}).test_client()
        fetches.responses = [
            FakeResponse(status=302, headers={"location": "https://evil.test/a.png"})
        ]
        assert client.get("/p/hash?url=https://example.com/a.png").status_code == 400
        assert fetches.urls == ["https://example.com/a.png"]

    def test_too_many_redirects_is_a_bad_request(self, client, fetches):
        fetches.responses = [
            FakeResponse(status=302, headers={"location": "/next"})
            for _ in range(routes.MAX_REDIRECTS + 1)
        ]
        assert client.get("/p/hash?url=https://example.com/a").status_code == 400

    @pytest.mark.parametrize("url", ["ftp://example.com/a.png", "file:///etc/passwd", "not a url"])
    def test_an_unsafe_url_is_refused_before_fetching(self, client, fetches, url):
        assert client.get("/p/hash", query_string={"url": url}).status_code == 400
        assert fetches.urls == []

    @pytest.mark.parametrize(
        "response, status",
        [
            (FakeResponse(status=404), 400),
            (FakeResponse(status=503), 502),
            (requests.ConnectionError("refused"), 502),
            (requests.exceptions.ChunkedEncodingError("cut off"), 502),
            (requests.Timeout("slow"), 504),
        ],
    )
    def test_fetch_failures_say_whether_a_retry_may_help(self, client, fetches, response, status):
        fetches.responses = [response]
        assert client.get("/p/hash?url=https://example.com/a.png").status_code == status

    def test_a_declared_length_over_the_limit_is_refused_before_reading(self, fetches):
        client = make_app(MAX_REMOTE_FILE_SIZE=1000).test_client()
        fetches.responses = [FakeResponse(b"", headers={"content-length": "1001"})]
        assert client.get("/p/hash?url=https://example.com/a.png").status_code == 413

    def test_a_body_over_the_limit_is_refused(self, fetches):
        client = make_app(MAX_REMOTE_FILE_SIZE=1000).test_client()
        fetches.responses = [FakeResponse(b"x" * 1001)]
        assert client.get("/p/hash?url=https://example.com/a.png").status_code == 413


class TestBank:
    def test_adds_the_redacted_embedding_and_the_original_pdq(self, client, stand_ins):
        response = upload(client, "/p/bank/PRIVATE", image_bytes())
        assert response.status_code == 200
        # CLIP saw the redacted (black) image; PDQ saw the original (orange) file.
        hashes = {"pdq": "c87828", "clip_float": "000000"}
        assert response.get_json() == {"id": 1, "signals": hashes}
        assert stand_ins.added == [
            (
                "PRIVATE",
                hashes,
                {
                    "json": {
                        "privacy_protocol": DEFAULTS.protocol,
                        "privacy_redacted_signals": ["clip_float"],
                    }
                },
            )
        ]

    def test_keeps_the_callers_metadata_next_to_the_protocol(self, client, stand_ins):
        metadata = '{"content_id": "abc", "json": {"file_name": "a.png"}}'
        assert (
            upload(client, "/p/bank/PRIVATE", image_bytes(), metadata=metadata).status_code == 200
        )
        assert stand_ins.added[0][2] == {
            "content_id": "abc",
            "json": {
                "file_name": "a.png",
                "privacy_protocol": DEFAULTS.protocol,
                "privacy_redacted_signals": ["clip_float"],
            },
        }

    def test_the_caller_cannot_set_the_privacy_records(self, client, stand_ins):
        metadata = '{"json": {"privacy_protocol": "none", "privacy_redacted_signals": []}}'
        assert (
            upload(client, "/p/bank/PRIVATE", image_bytes(), metadata=metadata).status_code == 200
        )
        recorded = stand_ins.added[0][2]["json"]
        assert recorded["privacy_protocol"] == DEFAULTS.protocol
        assert recorded["privacy_redacted_signals"] == ["clip_float"]

    def test_invalid_metadata_is_a_bad_request(self, client, stand_ins):
        response = upload(client, "/p/bank/PRIVATE", image_bytes(), metadata='{"unknown": 1}')
        assert response.status_code == 400
        assert stand_ins.added == []

    def test_an_upload_over_the_limit_is_too_large_before_its_metadata_is_read(self, stand_ins):
        client = make_app(MAX_REMOTE_FILE_SIZE=1000).test_client()
        image = image_bytes(size=(400, 400), fmt="BMP")
        response = upload(client, "/p/bank/PRIVATE", image, metadata="{}")
        assert response.status_code == 413
        # Refused by Werkzeug while reading the body, not after the whole form was parsed.
        assert response.get_json() != {"message": "Image too large"}
        assert stand_ins.added == []

    def test_an_unknown_bank_is_not_found(self, client, stand_ins):
        assert upload(client, "/p/bank/NOPE", image_bytes()).status_code == 404
        assert stand_ins.added == []

    def test_other_settings_redact_and_are_recorded(self, stand_ins, monkeypatch):
        monkeypatch.setenv("HMA_PRIVACY_THRESHOLD", "0.2")
        client = make_app().test_client()
        assert upload(client, "/p/bank/PRIVATE", image_bytes()).status_code == 200
        assert stand_ins.redact.settings == Settings(threshold=0.2)
        assert stand_ins.added[0][2]["json"]["privacy_protocol"] == Settings(threshold=0.2).protocol

    def test_a_failed_redaction_banks_nothing(self, client, stand_ins, monkeypatch):
        def broken(image, settings):
            raise RuntimeError("model failed")

        monkeypatch.setattr(routes, "redact", broken)
        assert upload(client, "/p/bank/PRIVATE", image_bytes()).status_code == 500
        assert stand_ins.added == []


def test_the_hma_internals_used_for_banking_have_the_expected_shape():
    """get_bank, bank_add_metadata and add_to_bank call HMA internals, which a new HMA release
    could change; this fails first if it does."""
    from OpenMediaMatch.blueprints import curation
    from OpenMediaMatch.schemas.curation import BankedContentMetadata
    from OpenMediaMatch.storage.postgres.impl import DefaultOMMStore

    assert list(inspect.signature(curation._bank_add_signals).parameters) == [
        "bank",
        "signal_type_to_signal_str",
        "metadata",
        "note",
    ]
    assert list(inspect.signature(curation._validate_bank_add_metadata).parameters) == []
    metadata = BankedContentMetadata(content_id="abc", json={"a": 1})
    metadata.json_data = {**metadata.json_data, "privacy_protocol": DEFAULTS.protocol}
    assert metadata.model_dump(by_alias=True, exclude_none=True) == {
        "content_id": "abc",
        "json": {"a": 1, "privacy_protocol": DEFAULTS.protocol},
    }
    assert list(inspect.signature(DefaultOMMStore.get_bank).parameters) == ["self", "name"]
