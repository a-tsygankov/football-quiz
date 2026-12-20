#!/usr/bin/env bash
# Re-render a saved quiz pack's clips with the current caption and title-card hiding, keeping
# every question, option, answer and detail. Starts Clip Studio if it isn't running.
#   bash scripts/rerender-pack.sh <pack-id> --source <YouTube URL or video file> [--source ...] [--episodes id1 id2]
# Example:
#   bash scripts/rerender-pack.sh top-5-football-goals --source https://www.youtube.com/watch?v=Fk1YTBFFftM
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 1 && "$1" != -* ]] || { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
bash scripts/clip.sh start studio
PY=.venv/bin/python
[[ -x "$PY" ]] || PY=python3
exec "$PY" clip-studio/rerender_pack.py "$@"
