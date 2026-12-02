"""Video routes served from HMA through APP_HOOK (see omm_config.py).

GET|POST /v/frames returns a video's key frames with their clip_float embeddings; POST
/v/bank/<bank> adds them to a bank as one item per frame. Errors are JSON {"message": ...}.
"""
import contextlib
import hashlib
import tempfile
import typing as t
from urllib.parse import urljoin

import cv2
import numpy as np
import requests
from flask import Blueprint, Flask, abort, current_app, jsonify, request
from PIL import Image
from werkzeug.exceptions import HTTPException

from .frames import UnreadableVideoError
from .pipeline import PipelineConfig, PipelineReport, VideoFrames, select_video_frames
from .settings import env_value

# Same default as HMA's MAX_REMOTE_FILE_SIZE for images; raise it with HMA_VIDEO_MAX_BYTES.
DEFAULT_MAX_BYTES = 100 * 1024 * 1024
MAX_REDIRECTS = 5
FETCH_TIMEOUT_SECONDS = 30  # per connection attempt and per read, as HMA uses for images
CHUNK_BYTES = 64 * 1024

bp = Blueprint("video", __name__, url_prefix="/v")
bank_bp = Blueprint("video_bank", __name__, url_prefix="/v")


def json_error(error: HTTPException):
    return jsonify({"message": error.description}), error.code


bp.register_error_handler(HTTPException, json_error)
bank_bp.register_error_handler(HTTPException, json_error)


def register(app: Flask) -> None:
    """HMA's APP_HOOK: /v/frames for hashers, /v/bank for curators."""
    if app.config.get("ROLE_HASHER", False):
        app.register_blueprint(bp)
    if app.config.get("ROLE_CURATOR", False):
        app.register_blueprint(bank_bp)


def max_video_bytes() -> int:
    return env_value("HMA_VIDEO_MAX_BYTES", DEFAULT_MAX_BYTES, int)


def clip_embed(images: t.Sequence[np.ndarray]) -> t.List[np.ndarray]:
    """CLIP vectors of BGR frames, as HMA computes clip_float for images."""
    # Imported here: loading the extension's config builds the CLIP hasher.
    from tx_extension_clip.config import CLIP_HASHER

    rgb = [Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB)) for image in images]
    return list(CLIP_HASHER.get_float_vectors_from_image_list(rgb))


def to_clip_float(vector: np.ndarray) -> str:
    """A vector as a clip_float string: little-endian float32 bytes in hex."""
    return np.asarray(vector, dtype="<f4").tobytes().hex()


def report_json(report: PipelineReport) -> t.Dict[str, t.Any]:
    quality = report.quality
    return {
        "slices": quality.slices,
        "frames_assessed": quality.frames_assessed,
        "junk_frames": dict(quality.junk_frames),
        "slices_dropped": quality.slices_dropped,
        "pixel_duplicates": report.pixel_duplicates,
        "embedding_duplicates": report.embedding_duplicates,
        "thinned": report.thinned,
        "kept": report.kept,
        "no_usable_frames": report.no_usable_frames,
    }


def select_frames(path: str) -> VideoFrames:
    try:
        result = select_video_frames(path, clip_embed, PipelineConfig.from_env())
    except UnreadableVideoError:
        # The error names the temporary file, which means nothing to the caller.
        abort(400, "The file is not a readable video")
    # Counts only: the URL and the content are not logged.
    current_app.logger.info("video frames: %s", result.report.summary())
    return result


def download(url: str, out: t.BinaryIO, max_bytes: int) -> None:
    """Download url into out. Redirects are followed by hand so each hop passes HMA's URL
    checks (HMA_ALLOWED_HOSTNAMES)."""
    from OpenMediaMatch.blueprints.hashing import is_valid_url

    for _ in range(MAX_REDIRECTS + 1):
        if not is_valid_url(url):
            abort(400, "Invalid or unsafe URL provided")
        try:
            with requests.get(
                url, stream=True, timeout=FETCH_TIMEOUT_SECONDS, allow_redirects=False
            ) as response:
                if response.is_redirect:
                    url = urljoin(url, response.headers["location"])
                    continue
                if not response.ok:
                    abort(400, f"Failed to fetch URL: HTTP {response.status_code}")
                length = response.headers.get("content-length", "")
                if length.isdigit() and int(length) > max_bytes:
                    abort(413, "Video too large")
                written = 0
                for chunk in response.iter_content(CHUNK_BYTES):
                    written += len(chunk)
                    if written > max_bytes:
                        abort(413, "Video too large")
                    out.write(chunk)
                out.flush()
                return
        except requests.RequestException as e:
            abort(400, f"Failed to fetch URL: {e}")
    abort(400, "Too many redirects")


@contextlib.contextmanager
def received_video(allow_url: bool, allow_upload: bool) -> t.Iterator[str]:
    """A temporary copy of the request's video (`url` parameter or "video" upload)."""
    url = request.args.get("url", "") if allow_url else ""
    with tempfile.NamedTemporaryFile() as tmp:
        if url:
            download(url, tmp, max_video_bytes())
        elif allow_upload:
            # Werkzeug answers 413 past this; the margin covers the multipart framing.
            request.max_content_length = max_video_bytes() + 64 * 1024
            upload = request.files.get("video")
            if upload is None:
                abort(
                    400,
                    'Give the video as the url query parameter or the multipart form field "video"'
                    if allow_url
                    else 'Upload the video as the multipart form field "video"',
                )
            upload.save(tmp)
            tmp.flush()
        else:
            abort(400, "url is required")
        yield tmp.name


def sha256_of(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(CHUNK_BYTES), b""):
            digest.update(chunk)
    return digest.hexdigest()


@bp.get("/frames")
def frames_from_url():
    with received_video(allow_url=True, allow_upload=False) as path:
        result = select_frames(path)
    return frames_json(result)


@bp.post("/frames")
def frames_from_upload():
    with received_video(allow_url=False, allow_upload=True) as path:
        result = select_frames(path)
    return frames_json(result)


def frames_json(result: VideoFrames):
    return jsonify(
        {
            "frames": [
                {
                    "index": frame.index,
                    "seconds": round(frame.seconds, 3),
                    "clip_float": to_clip_float(frame.embedding),
                }
                for frame in result.frames
            ],
            "report": report_json(result.report),
        }
    )


# These use HMA internals; test_routes.py checks their shape.


def get_bank(bank_name: str):
    from OpenMediaMatch import persistence

    return persistence.get_storage().get_bank(bank_name)


def add_frame(bank, clip_float: str, metadata: t.Dict[str, t.Any]) -> int:
    """Add one frame to the bank as its own item and return the item id."""
    from OpenMediaMatch.blueprints.curation import _bank_add_signals
    from OpenMediaMatch.schemas.curation import BankedContentMetadata

    added = _bank_add_signals(
        bank, {"clip_float": clip_float}, BankedContentMetadata(**metadata)
    )
    return added["id"]


def remove_frame(bank_name: str, content_id: int) -> None:
    from OpenMediaMatch import persistence

    persistence.get_storage().bank_remove_content(bank_name, content_id)


@bank_bp.post("/bank/<bank_name>")
def bank_video(bank_name: str):
    """Add every kept frame of a video to a bank, or none of them."""
    bank = get_bank(bank_name)
    if not bank:
        abort(404, f"bank '{bank_name}' not found")
    with received_video(allow_url=True, allow_upload=True) as path:
        result = select_frames(path)
        content_id = sha256_of(path)
    if not result.frames:
        abort(422, "The video has no usable frames, so nothing was added")

    file_name = request.args.get("file_name")
    added: t.List[t.Tuple[int, t.Any]] = []
    try:
        for frame in result.frames:
            frame_json = {"frame_index": frame.index, "seconds": round(frame.seconds, 3)}
            if file_name:
                frame_json["file_name"] = file_name
            item_id = add_frame(
                bank,
                to_clip_float(frame.embedding),
                {"content_id": content_id, "json": frame_json},
            )
            added.append((item_id, frame))
    except Exception:
        for item_id, _ in added:
            remove_frame(bank_name, item_id)
        raise

    current_app.logger.info("video banked: %d frames", len(added))
    return (
        jsonify(
            {
                "content_id": content_id,
                "items": [
                    {"id": item_id, "index": frame.index, "seconds": round(frame.seconds, 3)}
                    for item_id, frame in added
                ],
                "report": report_json(result.report),
            }
        ),
        201,
    )
