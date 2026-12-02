"""Tests for video.routes: the /v/frames routes on a bare Flask app, with a stand-in
embedding and remote fetches served from memory. One test runs the real CLIP model, to check
that a video frame gets the same clip_float as the frame hashed as an image."""

import io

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
    app.config.update({"ROLE_HASHER": True, "ALLOWED_HOSTNAMES": set(), **config})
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

        def get(self, url, **kwargs):
            assert kwargs["allow_redirects"] is False and kwargs["stream"] is True
            self.urls.append(url)
            response = self.responses.pop(0)
            if isinstance(response, Exception):
                raise response
            return response

    fake = Fetches()
    fake.responses, fake.urls = [], []
    monkeypatch.setattr(routes.requests, "get", fake.get)
    return fake


class TestRegister:
    def test_routes_are_only_served_when_hma_hashes(self, three_scenes):
        assert upload(make_app(ROLE_HASHER=False).test_client(), three_scenes).status_code == 404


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
        "response", [FakeResponse(status=404), requests.ConnectionError("refused"), requests.Timeout("slow")]
    )
    def test_a_failed_fetch_is_a_bad_request(self, client, fetches, response):
        fetches.responses = [response]
        assert client.get("/v/frames", query_string={"url": "https://videos.example/v"}).status_code == 400


def test_to_clip_float_is_little_endian_float32_hex():
    vector = np.array([1.0, -2.5], dtype=np.float32)
    assert routes.to_clip_float(vector) == "0000803f000020c0"


def test_a_frame_embeds_as_the_same_frame_hashed_as_an_image():
    """Runs the real CLIP model, so it needs the HMA CLIP image (it loads in a few seconds)."""
    signal = pytest.importorskip("tx_extension_clip").CLIPFloatSignal
    frame = detailed(7)
    ok, png = cv2.imencode(".png", frame)  # lossless, so both paths see the same pixels
    assert ok
    from_image = np.frombuffer(bytes.fromhex(signal.hash_from_bytes(png.tobytes())), dtype="<f4")
    (from_video,) = REAL_CLIP_EMBED([frame])
    clip_float = routes.to_clip_float(from_video)
    assert len(clip_float) == 4096
    assert np.allclose(np.frombuffer(bytes.fromhex(clip_float), dtype="<f4"), from_image, atol=1e-5)
