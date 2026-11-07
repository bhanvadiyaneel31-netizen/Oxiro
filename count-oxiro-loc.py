#!/usr/bin/env python3
"""Convenience root wrapper for scripts/count-oxiro-loc.py."""
import runpy
from pathlib import Path

if __name__ == "__main__":
    target = Path(__file__).resolve().parent / "scripts" / "count-oxiro-loc.py"
    runpy.run_path(str(target), run_name="__main__")
