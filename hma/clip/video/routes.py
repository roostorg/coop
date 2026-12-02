"""HTTP routes that serve the key frames of a video from HMA.

omm_config.py registers them with HMA's APP_HOOK. Both routes answer with the kept frames, in
video order, each with its position and its clip_float embedding (the same 4096-character hex
that /h/hash returns for an image), plus a report of what was dropped and why:

  GET  /v/frames?url=<video url>       fetches the video, like GET /h/hash?url=
  POST /v/frames                        the video uploaded as the multipart form field "video"

A video whose frames are all junk (black, colour bars, blur) gets an empty frame list and
"no_usable_frames": true, so the caller can tell the user instead of matching nothing.
Errors are JSON, {"message": ...}: 400 for an unsafe or unreachable URL or a file that is not
a readable video, 413 for a video over HMA_VIDEO_MAX_BYTES.
"""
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
from .pipeline import PipelineConfig, PipelineReport, select_video_frames
from .settings import env_value

# Same default as HMA's MAX_REMOTE_FILE_SIZE for images; raise it with HMA_VIDEO_MAX_BYTES.
DEFAULT_MAX_BYTES = 100 * 1024 * 1024
MAX_REDIRECTS = 5
FETCH_TIMEOUT_SECONDS = 30  # per connection attempt and per read, as HMA uses for images
CHUNK_BYTES = 64 * 1024

bp = Blueprint("video", __name__, url_prefix="/v")


@bp.errorhandler(HTTPException)
def json_error(error: HTTPException):
    return jsonify({"message": error.description}), error.code


def register(app: Flask) -> None:
    """HMA's APP_HOOK: serve /v/frames when this HMA hashes content."""
    if app.config.get("ROLE_HASHER", False):
        app.register_blueprint(bp)


def max_video_bytes() -> int:
    return env_value("HMA_VIDEO_MAX_BYTES", DEFAULT_MAX_BYTES, int)


def clip_embed(images: t.Sequence[np.ndarray]) -> t.List[np.ndarray]:
    """CLIP vectors of BGR frames, from the model and preprocessing HMA uses for clip_float."""
    # Imported here: loading the extension's config builds the CLIP hasher.
    from tx_extension_clip.config import CLIP_HASHER

    rgb = [Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB)) for image in images]
    return list(CLIP_HASHER.get_float_vectors_from_image_list(rgb))


def to_clip_float(vector: np.ndarray) -> str:
    """The clip_float signal string of a vector: its little-endian float32 bytes as hex."""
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


def frames_response(path: str):
    try:
        result = select_video_frames(path, clip_embed, PipelineConfig.from_env())
    except UnreadableVideoError:
        # The error names the temporary file, which means nothing to the caller.
        abort(400, "The file is not a readable video")
    # Counts only: the URL and the content are not logged.
    current_app.logger.info("video frames: %s", result.report.summary())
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


def download(url: str, out: t.BinaryIO, max_bytes: int) -> None:
    """Write the body at url to out, aborting the request on an unsafe URL, a failed fetch or
    a body over max_bytes. Redirects are followed by hand so every hop is checked against
    HMA's URL rules (http(s) only, HMA_ALLOWED_HOSTNAMES when set)."""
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


@bp.get("/frames")
def frames_from_url():
    url = request.args.get("url", "")
    if not url:
        abort(400, "url is required")
    with tempfile.NamedTemporaryFile() as tmp:
        download(url, tmp, max_video_bytes())
        return frames_response(tmp.name)


@bp.post("/frames")
def frames_from_upload():
    # Werkzeug answers 413 itself once the body passes this, chunked uploads included. The
    # margin leaves room for the multipart framing around a video of exactly the limit.
    request.max_content_length = max_video_bytes() + 64 * 1024
    upload = request.files.get("video")
    if upload is None:
        abort(400, 'Upload the video as the multipart form field "video"')
    with tempfile.NamedTemporaryFile() as tmp:
        upload.save(tmp)
        tmp.flush()
        return frames_response(tmp.name)
