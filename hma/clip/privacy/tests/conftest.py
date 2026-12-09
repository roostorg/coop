"""Makes the privacy package importable when pytest runs these tests from hma/clip."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
