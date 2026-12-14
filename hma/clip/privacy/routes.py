"""Private hashing routes served from HMA through APP_HOOK (see omm_config.py).

Only the semantic embeddings (REDACTED_SIGNAL_TYPES), which can retain recoverable identifying
detail, are computed from a copy in which redact.redact() has blacked out faces, tattoos and
text. GET|POST /p/hash returns those embeddings. POST /p/bank/<bank> adds them to a bank
together with the other hashes, such as PDQ, computed from the original image as /h/hash
computes them, so a private bank still matches exact copies. Both take the image as the `url`
parameter or the form field "photo", as /h/hash does. An image that cannot be redacted is never
hashed or banked. Errors are JSON {"message": ...}.
"""

import tempfile
import typing as t
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urljoin

import requests
from flask import Blueprint, Flask, abort, current_app, request
from OpenMediaMatch.utils.flask_utils import api_error_handler
from PIL import Image, UnidentifiedImageError
from werkzeug.exceptions import HTTPException

from .redact import Settings, redact

MAX_REDIRECTS = 5
FETCH_TIMEOUT_SECONDS = 30  # per connection attempt and per read, as HMA uses
CHUNK_BYTES = 64 * 1024
UPLOAD_FIELD = "photo"
# Signal types computed from the redacted image; every other one is computed from the original.
REDACTED_SIGNAL_TYPES = frozenset({"clip_float"})

bp = Blueprint("privacy", __name__, url_prefix="/p")
bank_bp = Blueprint("privacy_bank", __name__, url_prefix="/p")

# JSON errors, {"message": ...}, as HMA's own API blueprints answer.
bp.register_error_handler(HTTPException, api_error_handler)
bank_bp.register_error_handler(HTTPException, api_error_handler)


def register(app: Flask) -> None:
    """HMA's APP_HOOK: /p/hash for hashers, /p/bank for curators. Reads the redaction settings
    once, so a malformed HMA_PRIVACY_* variable stops HMA from starting."""
    app.config["PRIVACY_SETTINGS"] = Settings.from_env()
    if app.config.get("ROLE_HASHER", False):
        app.register_blueprint(bp)
    if app.config.get("ROLE_CURATOR", False):
        app.register_blueprint(bank_bp)


def max_image_bytes() -> int:
    """MAX_REMOTE_FILE_SIZE, with HMA's default, so these routes share the limit of /h/hash."""
    from OpenMediaMatch.blueprints.hashing import DEFAULT_MAX_REMOTE_FILE_SIZE

    return int(current_app.config.get("MAX_REMOTE_FILE_SIZE") or DEFAULT_MAX_REMOTE_FILE_SIZE)


def limit_request_size() -> None:
    """Werkzeug answers 413 for a request body past the image limit; the margin covers the
    multipart framing. Set before the form is first read."""
    request.max_content_length = max_image_bytes() + 64 * 1024


def download(url: str, out: t.BinaryIO, max_bytes: int) -> None:
    """Download url into out. Redirects are followed by hand so each hop passes HMA's URL
    checks (HMA_ALLOWED_HOSTNAMES). Failures that may pass (the server's 5xx, connection
    errors, timeouts) answer 502 or 504, so the caller can retry them."""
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
                    status = 502 if response.status_code >= 500 else 400
                    abort(status, f"Failed to fetch URL: HTTP {response.status_code}")
                length = response.headers.get("content-length", "")
                if length.isdigit() and int(length) > max_bytes:
                    abort(413, "Image too large")
                written = 0
                for chunk in response.iter_content(CHUNK_BYTES):
                    written += len(chunk)
                    if written > max_bytes:
                        abort(413, "Image too large")
                    out.write(chunk)
                out.flush()
                return
        except requests.Timeout as e:
            abort(504, f"Failed to fetch URL: {e}")
        except (requests.ConnectionError, requests.exceptions.ChunkedEncodingError) as e:
            # Refused, reset or cut off mid-body: it may work next time.
            abort(502, f"Failed to fetch URL: {e}")
        except requests.RequestException as e:
            abort(400, f"Failed to fetch URL: {e}")
    abort(400, "Too many redirects")


@contextmanager
def received_file() -> t.Iterator[t.IO[bytes]]:
    """The request's image (`url` parameter or "photo" upload) in a named temporary file, so
    hashers can read the original bytes from its path, as /h/hash does."""
    url = request.args.get("url", "")
    with tempfile.NamedTemporaryFile() as tmp:
        if url:
            download(url, tmp, max_image_bytes())
        else:
            limit_request_size()
            uploads = request.files.getlist(UPLOAD_FIELD)
            if len(uploads) != 1 or len(request.files) != 1:
                abort(
                    400, f'Give one image as the url parameter or the form field "{UPLOAD_FIELD}"'
                )
            uploads[0].save(tmp)
            if tmp.tell() > max_image_bytes():
                abort(413, "Image too large")
        tmp.flush()
        tmp.seek(0)
        yield tmp


def decode(file: t.IO[bytes]) -> Image.Image:
    """The image in file, fully decoded."""
    try:
        image = Image.open(file)
        image.load()
    except Image.DecompressionBombError:
        abort(413, "Image has too many pixels")
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        abort(400, "The file is not a readable image")
    return image


def file_hashers() -> dict[str, t.Any]:
    """Every signal type HMA has enabled for photos that hashes a file, by name."""
    from OpenMediaMatch.persistence import get_storage
    from threatexchange.content_type.photo import PhotoContent
    from threatexchange.signal_type.signal_base import FileHasher

    signal_types = get_storage().get_enabled_signal_types_for_content_type(PhotoContent)
    return {name: st for name, st in signal_types.items() if issubclass(st, FileHasher)}


def redacted_hashes(image: Image.Image, hashers: dict[str, t.Any]) -> dict[str, str]:
    """The redacted image's hash for each of the hashers in REDACTED_SIGNAL_TYPES."""
    redacted = redact(image, current_app.config["PRIVACY_SETTINGS"])
    with tempfile.TemporaryDirectory() as tmp_dir:
        # PNG, so the hashers read exactly the redacted pixels; light compression is
        # enough for a file that is read once.
        path = Path(tmp_dir) / "redacted.png"
        redacted.save(path, compress_level=1)
        return {
            name: st.hash_from_file(path)
            for name, st in hashers.items()
            if name in REDACTED_SIGNAL_TYPES
        }


def original_hashes(path: str, hashers: dict[str, t.Any]) -> dict[str, str]:
    """The original file's hash for each of the hashers not in REDACTED_SIGNAL_TYPES."""
    return {
        name: st.hash_from_file(Path(path))
        for name, st in hashers.items()
        if name not in REDACTED_SIGNAL_TYPES
    }


@bp.route("/hash", methods=["GET", "POST"])
def hash_private():
    with received_file() as file:
        return redacted_hashes(decode(file), file_hashers())


# These use HMA internals; test_routes.py checks their shape.


def get_bank(bank_name: str):
    from OpenMediaMatch import persistence

    return persistence.get_storage().get_bank(bank_name)


def bank_add_metadata():
    """The request's `metadata`, read as HMA's /c/bank/<bank>/content reads it."""
    from OpenMediaMatch.blueprints.curation import _validate_bank_add_metadata

    return _validate_bank_add_metadata()


def add_to_bank(bank, hashes: dict[str, str], metadata) -> dict[str, t.Any]:
    from OpenMediaMatch.blueprints.curation import _bank_add_signals

    return _bank_add_signals(bank, hashes, metadata)


@bank_bp.post("/bank/<bank_name>")
def bank_private(bank_name: str):
    """Add the image's hashes to a bank as one item: the embeddings in REDACTED_SIGNAL_TYPES of
    the redacted image, and the other hashes of the original. Its metadata records the redaction
    settings as privacy_protocol and the redacted signal types as privacy_redacted_signals."""
    from OpenMediaMatch.schemas.curation import BankedContentMetadata

    bank = get_bank(bank_name)
    if not bank:
        abort(404, f"bank '{bank_name}' not found")
    limit_request_size()
    metadata = bank_add_metadata() or BankedContentMetadata()
    hashers = file_hashers()
    with received_file() as file:
        # Redacted first, so an image that cannot be redacted is not banked at all.
        redacted = redacted_hashes(decode(file), hashers)
        hashes = {**original_hashes(file.name, hashers), **redacted}
    metadata.json_data = {
        **(metadata.json_data or {}),
        "privacy_protocol": current_app.config["PRIVACY_SETTINGS"].protocol,
        "privacy_redacted_signals": sorted(redacted),
    }
    return add_to_bank(bank, hashes, metadata)
