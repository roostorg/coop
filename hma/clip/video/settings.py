"""Reading settings from environment variables."""

import math
import os
from typing import Callable, TypeVar

T = TypeVar("T")


def env_value(name: str, default, cast: Callable[[str], T] = float):
    """The variable converted with cast, or default when it is unset or empty. A value that
    does not convert, or a number that is not finite, is an error naming the variable."""
    value = os.getenv(name, "").strip()
    if not value:
        return default
    try:
        result = cast(value)
    except ValueError as e:
        raise ValueError(f"{name}={value!r} is not a valid {cast.__name__}") from e
    if isinstance(result, float) and not math.isfinite(result):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    return result
