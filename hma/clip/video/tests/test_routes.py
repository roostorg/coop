"""Tests for video.routes on a bare Flask app, with a stand-in embedding and fetches
served from memory; one test runs the real CLIP model.
"""

import hashlib
import inspect
import io
import time
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
import requests
from flask import Flask

from video import routes
from video_testing import detailed, scenes_video, write_video

# Kept before the autouse fixture below replaces it, for the one test that runs real CLIP.
REAL_CLIP_EMBED = routes.clip_embed


def fake_embed(images):
    """A frame's 8x8 grayscale picture, so equal frames embed equally."""
    vectors = []
    for image in images:
        small = cv2.resize(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), (8, 8), interpolation=cv2.INTER_AREA)
        small = small.astype(np.float32).ravel()
        vectors.append(small - small.mean())
    return vectors


def make_app(**config):
    app = Flask(__name__)
    app.config.update(
        {"ROLE_HASHER": True, "ROLE_CURATOR": True, "ALLOWED_HOSTNAMES": set(), **config}
    )
    routes.register(app)
    return app


@pytest.fixture(autouse=True)
def simple_sampling(monkeypatch):
    """One frame per second without scene detection, embedded by fake_embed."""
    monkeypatch.setattr(routes, "clip_embed", fake_embed)
    monkeypatch.setenv("HMA_VIDEO_SCENE_DETECTOR", "none")
    monkeypatch.setenv("HMA_VIDEO_CANDIDATE_WINDOW_SECONDS", "0")


@pytest.fixture
def client():
    return make_app().test_client()


@pytest.fixture
def three_scenes(tmp_path):
    """Three distinct one-second scenes: three frames are kept."""
    with open(scenes_video(tmp_path / "v.avi", [(1, 10), (2, 10), (3, 10)]), "rb") as f:
        return f.read()


def upload(client, data, field="video"):
    return client.post(
        "/v/frames", data={field: (io.BytesIO(data), "v.avi")}, content_type="multipart/form-data"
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
        responses = []
        urls = []

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def get(self, url, **kwargs):
            assert kwargs["allow_redirects"] is False and kwargs["stream"] is True
            self.urls.append(url)
            response = self.responses.pop(0)
            if isinstance(response, Exception):
                raise response
            return response

    fake = Fetches()
    fake.responses, fake.urls = [], []
    monkeypatch.setattr(routes, "http_session", lambda: fake)
    return fake


class TestRegister:
    def test_frames_are_only_served_when_hma_hashes(self, three_scenes):
        assert upload(make_app(ROLE_HASHER=False).test_client(), three_scenes).status_code == 404

    def test_banking_is_only_served_when_hma_curates(self, three_scenes):
        client = make_app(ROLE_CURATOR=False).test_client()
        response = client.post(
            "/v/bank/B",
            data={"video": (io.BytesIO(three_scenes), "v.avi")},
            content_type="multipart/form-data",
        )
        assert response.status_code == 404


class TestUpload:
    def test_returns_the_kept_frames_in_order_with_their_embeddings(self, client, three_scenes):
        response = upload(client, three_scenes)
        assert response.status_code == 200
        body = response.get_json()
        assert [f["index"] for f in body["frames"]] == [5, 15, 25]
        assert [f["seconds"] for f in body["frames"]] == [0.5, 1.5, 2.5]
        vector = np.frombuffer(bytes.fromhex(body["frames"][0]["clip_float"]), dtype="<f4")
        assert vector.shape == (64,)
        report = body["report"]
        assert (report["slices"], report["kept"], report["no_usable_frames"]) == (3, 3, False)

    def test_a_missing_field_is_a_bad_request(self, client, three_scenes):
        assert upload(client, three_scenes, field="photo").status_code == 400

    def test_a_file_that_is_not_a_video_is_a_bad_request(self, client):
        response = upload(client, b"this is not a video")
        assert response.status_code == 400
        assert response.get_json() == {"message": "The file is not a readable video"}

    def test_a_video_over_the_size_limit_is_refused(self, client, three_scenes, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_MAX_BYTES", "1000")
        response = upload(client, three_scenes)
        assert response.status_code == 413
        assert "message" in response.get_json()

    def test_the_size_limit_is_exact(self, client, three_scenes, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_MAX_BYTES", str(len(three_scenes) - 1))
        assert upload(client, three_scenes).status_code == 413
        monkeypatch.setenv("HMA_VIDEO_MAX_BYTES", str(len(three_scenes)))
        assert upload(client, three_scenes).status_code == 200

    def test_a_video_of_only_junk_says_so(self, client, tmp_path):
        flat = np.full((360, 640, 3), 0, np.uint8)
        with open(write_video(tmp_path / "black.avi", [flat] * 30), "rb") as f:
            response = upload(client, f.read())
        assert response.status_code == 200
        body = response.get_json()
        assert body["frames"] == [] and body["report"]["no_usable_frames"] is True
        assert body["report"]["junk_frames"] == {"flat": 3}

    def test_the_frame_cap_applies(self, client, three_scenes, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_MAX_FRAMES", "2")
        body = upload(client, three_scenes).get_json()
        assert [f["index"] for f in body["frames"]] == [5, 25]
        assert body["report"]["thinned"] == 1


class TestUrl:
    def test_fetches_the_video_and_returns_its_frames(self, client, three_scenes, fetches):
        fetches.responses = [FakeResponse(three_scenes)]
        response = client.get("/v/frames", query_string={"url": "https://videos.example/v.avi"})
        assert response.status_code == 200
        assert len(response.get_json()["frames"]) == 3
        assert fetches.urls == ["https://videos.example/v.avi"]

    def test_a_missing_url_is_a_bad_request(self, client):
        assert client.get("/v/frames").status_code == 400

    @pytest.mark.parametrize("url", ["file:///etc/passwd", "ftp://videos.example/v.avi", "not a url"])
    def test_an_unsafe_url_is_never_fetched(self, client, fetches, url):
        response = client.get("/v/frames", query_string={"url": url})
        assert response.status_code == 400
        assert response.get_json() == {"message": "Invalid or unsafe URL provided"}
        assert fetches.urls == []

    def test_redirects_are_followed(self, client, three_scenes, fetches):
        fetches.responses = [
            FakeResponse(status=302, headers={"location": "/moved.avi"}),
            FakeResponse(three_scenes),
        ]
        response = client.get("/v/frames", query_string={"url": "https://videos.example/v.avi"})
        assert response.status_code == 200
        assert fetches.urls == ["https://videos.example/v.avi", "https://videos.example/moved.avi"]

    def test_a_redirect_off_the_allowlist_is_not_followed(self, three_scenes, fetches):
        client = make_app(ALLOWED_HOSTNAMES={"videos.example"}).test_client()
        fetches.responses = [FakeResponse(status=302, headers={"location": "http://169.254.169.254/"})]
        response = client.get("/v/frames", query_string={"url": "https://videos.example/v.avi"})
        assert response.status_code == 400
        assert fetches.urls == ["https://videos.example/v.avi"]

    def test_too_many_redirects(self, client, fetches):
        fetches.responses = [
            FakeResponse(status=302, headers={"location": "/again"}) for _ in range(routes.MAX_REDIRECTS + 1)
        ]
        assert client.get("/v/frames", query_string={"url": "https://videos.example/v"}).status_code == 400

    def test_a_declared_length_over_the_limit_is_refused(self, client, fetches, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_MAX_BYTES", "1000")
        fetches.responses = [FakeResponse(b"x", headers={"content-length": "5000"})]
        assert client.get("/v/frames", query_string={"url": "https://videos.example/v"}).status_code == 413

    def test_a_body_over_the_limit_is_refused_without_a_declared_length(self, client, three_scenes, fetches, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_MAX_BYTES", "1000")
        fetches.responses = [FakeResponse(three_scenes)]
        assert client.get("/v/frames", query_string={"url": "https://videos.example/v"}).status_code == 413

    @pytest.mark.parametrize(
        "response, status",
        [
            (FakeResponse(status=404), 400),  # the video is not there: retrying cannot help
            (FakeResponse(status=503), 502),  # the rest may pass, so the caller can retry
            (requests.ConnectionError("refused"), 502),
            (requests.exceptions.ChunkedEncodingError("cut off"), 502),
            (requests.Timeout("slow"), 504),
        ],
    )
    def test_a_failed_fetch_says_whether_it_may_pass(self, client, fetches, response, status):
        fetches.responses = [response]
        assert client.get("/v/frames", query_string={"url": "https://videos.example/v"}).status_code == status

    def test_a_download_past_the_deadline_stops(self, client, three_scenes, fetches, monkeypatch):
        monkeypatch.setenv("HMA_VIDEO_DEADLINE_SECONDS", "0.000001")
        fetches.responses = [FakeResponse(three_scenes)]
        response = client.get("/v/frames", query_string={"url": "https://videos.example/v"})
        assert response.status_code == 504
        assert "HMA_VIDEO_DEADLINE_SECONDS" in response.get_json()["message"]


class TestDeadline:
    def test_selection_past_the_deadline_is_final(self, client, three_scenes, monkeypatch):
        # 422, not 504: the same video would take as long again, so Coop does not retry it
        monkeypatch.setenv("HMA_VIDEO_DEADLINE_SECONDS", "0.000001")
        response = upload(client, three_scenes)
        assert response.status_code == 422
        assert "HMA_VIDEO_DEADLINE_SECONDS" in response.get_json()["message"]


def test_to_clip_float_is_little_endian_float32_hex():
    vector = np.array([1.0, -2.5], dtype=np.float32)
    assert routes.to_clip_float(vector) == "0000803f000020c0"


def test_a_frame_embeds_as_the_same_frame_hashed_as_an_image():
    """Runs the real CLIP model, so it needs the HMA CLIP image (it loads in a few seconds)."""
    # Imported here, not skipped when missing: these tests run in the CLIP image.
    from tx_extension_clip import CLIPFloatSignal as signal
    frame = detailed(7)
    ok, png = cv2.imencode(".png", frame)  # lossless, so both paths see the same pixels
    assert ok
    from_image = np.frombuffer(bytes.fromhex(signal.hash_from_bytes(png.tobytes())), dtype="<f4")
    (from_video,) = REAL_CLIP_EMBED([frame])
    clip_float = routes.to_clip_float(from_video)
    assert len(clip_float) == 4096
    assert np.allclose(np.frombuffer(bytes.fromhex(clip_float), dtype="<f4"), from_image, atol=1e-5)


class FakeBanks:
    """HMA's bank storage, in memory: one bank, BANK, whose items are listed in `items`."""

    def __init__(self, fail_after=None, fail_removing=None):
        self.items = {}
        self.fail_after = fail_after
        self.fail_removing = fail_removing

    def get_bank(self, name):
        return {"name": name} if name == "BANK" else None

    def add_frame(self, bank, clip_float, metadata):
        if self.fail_after is not None and len(self.items) >= self.fail_after:
            raise RuntimeError("storage failed")
        item_id = len(self.items) + 100
        self.items[item_id] = (bank["name"], clip_float, metadata)
        return item_id

    def remove_frame(self, bank_name, item_id):
        if item_id == self.fail_removing:
            raise RuntimeError("could not remove")
        assert self.items.pop(item_id)[0] == bank_name


@pytest.fixture
def banks(monkeypatch):
    fake = FakeBanks()
    monkeypatch.setattr(routes, "get_bank", fake.get_bank)
    monkeypatch.setattr(routes, "add_frame", fake.add_frame)
    monkeypatch.setattr(routes, "remove_frame", fake.remove_frame)
    return fake


def bank_upload(client, data, bank="BANK", query=None):
    return client.post(
        f"/v/bank/{bank}",
        query_string=query or {},
        data={"video": (io.BytesIO(data), "v.avi")},
        content_type="multipart/form-data",
    )


class TestBank:
    def test_adds_each_kept_frame_with_metadata_naming_the_video(self, client, three_scenes, banks):
        response = bank_upload(client, three_scenes, query={"file_name": "clip.avi"})
        assert response.status_code == 201
        body = response.get_json()
        sha = hashlib.sha256(three_scenes).hexdigest()
        assert body["content_id"] == sha
        assert body["items"] == [
            {"id": 100, "index": 5, "seconds": 0.5},
            {"id": 101, "index": 15, "seconds": 1.5},
            {"id": 102, "index": 25, "seconds": 2.5},
        ]
        assert body["report"]["kept"] == 3
        bank, clip_float, metadata = banks.items[101]
        assert bank == "BANK"
        assert len(clip_float) == 64 * 8  # fake_embed's 64 floats, as hex
        assert metadata == {
            "content_id": sha,
            "json": {"frame_index": 15, "seconds": 1.5, "file_name": "clip.avi"},
        }

    def test_leaves_out_the_file_name_when_none_is_given(self, client, three_scenes, banks):
        bank_upload(client, three_scenes)
        assert "file_name" not in banks.items[100][2]["json"]

    def test_fetches_a_video_by_url(self, client, three_scenes, banks, fetches):
        fetches.responses = [FakeResponse(three_scenes)]
        response = client.post("/v/bank/BANK", query_string={"url": "https://videos.example/v.avi"})
        assert response.status_code == 201
        assert len(banks.items) == 3

    def test_an_unknown_bank_is_not_found(self, client, three_scenes, banks):
        response = bank_upload(client, three_scenes, bank="NOPE")
        assert response.status_code == 404
        assert banks.items == {}

    def test_a_video_of_only_junk_adds_nothing(self, client, tmp_path, banks):
        flat = np.full((360, 640, 3), 0, np.uint8)
        with open(write_video(tmp_path / "black.avi", [flat] * 30), "rb") as f:
            response = bank_upload(client, f.read())
        assert response.status_code == 422
        assert "no usable frames" in response.get_json()["message"]
        assert banks.items == {}

    def test_a_failure_removes_the_frames_already_added(self, client, three_scenes, monkeypatch):
        fake = FakeBanks(fail_after=2)
        monkeypatch.setattr(routes, "get_bank", fake.get_bank)
        monkeypatch.setattr(routes, "add_frame", fake.add_frame)
        monkeypatch.setattr(routes, "remove_frame", fake.remove_frame)
        response = bank_upload(client, three_scenes)
        assert response.status_code == 500
        assert fake.items == {}

    def test_a_failed_removal_does_not_stop_the_rest(self, client, three_scenes, monkeypatch):
        fake = FakeBanks(fail_after=2, fail_removing=100)
        monkeypatch.setattr(routes, "get_bank", fake.get_bank)
        monkeypatch.setattr(routes, "add_frame", fake.add_frame)
        monkeypatch.setattr(routes, "remove_frame", fake.remove_frame)
        assert bank_upload(client, three_scenes).status_code == 500
        assert list(fake.items) == [100]  # only the frame that could not be removed is left

    def test_running_out_of_time_while_adding_removes_the_frames(self, client, three_scenes, banks, monkeypatch):
        late = {"by": 0}
        real = time.monotonic
        monkeypatch.setattr(routes, "time", SimpleNamespace(monotonic=lambda: real() + late["by"]))
        add = banks.add_frame

        def add_then_run_late(*args):
            late["by"] = 3600
            return add(*args)

        monkeypatch.setattr(routes, "add_frame", add_then_run_late)
        assert bank_upload(client, three_scenes).status_code == 422
        assert banks.items == {}

    def test_needs_a_video(self, client, banks):
        response = client.post("/v/bank/BANK")
        assert response.status_code == 400
        assert "url parameter" in response.get_json()["message"]

    def test_a_file_that_is_not_a_video_is_a_bad_request(self, client, banks):
        assert bank_upload(client, b"not a video").status_code == 400
        assert banks.items == {}


def test_the_hma_internals_used_for_banking_have_the_expected_shape():
    """add_frame, get_bank and remove_frame call HMA internals, which a new HMA release
    could change; this fails first if it does."""
    # A direct import, so a change in HMA fails here instead of being skipped.
    from OpenMediaMatch.blueprints import curation
    from OpenMediaMatch.schemas.curation import BankedContentMetadata
    from OpenMediaMatch.storage.postgres.impl import DefaultOMMStore

    assert list(inspect.signature(curation._bank_add_signals).parameters) == [
        "bank",
        "signal_type_to_signal_str",
        "metadata",
        "note",
    ]
    metadata = BankedContentMetadata(**{"content_id": "abc", "json": {"frame_index": 1}})
    assert metadata.model_dump(by_alias=True, exclude_none=True) == {
        "content_id": "abc",
        "json": {"frame_index": 1},
    }
    assert list(inspect.signature(DefaultOMMStore.get_bank).parameters) == ["self", "name"]
    assert list(inspect.signature(DefaultOMMStore.bank_remove_content).parameters) == [
        "self",
        "bank_name",
        "content_id",
    ]
