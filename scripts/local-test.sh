#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for cmd in python3 ffmpeg ffprobe; do command -v "$cmd" >/dev/null || { echo "$cmd required on PATH"; exit 1; }; done
python3 -m venv .venv
.venv/bin/python -m pip install -r clip-studio/requirements.txt
cd clip-studio
../.venv/bin/python -m unittest discover -v
if [[ "${1:-}" != "--test-only" ]]; then
  echo "Editor http://127.0.0.1:8765/ ; Quiz http://127.0.0.1:8765/quiz/"
  ../.venv/bin/python app.py
fi
