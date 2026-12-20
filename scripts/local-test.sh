#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v python3 >/dev/null || { echo "python3 required on PATH"; exit 1; }
command -v ffmpeg >/dev/null || echo "FFmpeg not found: the editor renders in the browser; FFmpeg is only needed for the service renderer (old browsers, non-MP4 files)."
python3 -m venv .venv
.venv/bin/python -m pip install -r clip-studio/requirements.txt
cd clip-studio
../.venv/bin/python -m unittest discover -v
if [[ "${1:-}" != "--test-only" ]]; then
  echo "Editor http://127.0.0.1:8765/ ; Quiz http://127.0.0.1:8765/quiz/"
  ../.venv/bin/python app.py
fi
