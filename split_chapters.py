"""Split a video into one file per chapter.

Chapters come from a JSON file shaped like
`{"chapters": [{"start": 0, "title": "Intro"}, {"start": 67.2, "title": "..."}]}`.
Each chapter runs to the next chapter's start, and the last one to the end of
the video. Cuts are re-encoded (H.264 CRF 18, AAC audio), so they are
frame-accurate rather than snapped to keyframes. Output files are named
`NN-chapter-title.mp4`.

    .venv/Scripts/python split_chapters.py <video> <chapters.json> <output-folder>
"""
import argparse
import json
import re
import subprocess
from pathlib import Path


def slug(title):
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "chapter"


def chapter_spans(chapters, duration):
    """(number, start, end, filename stem) for each chapter, ordered by start."""
    chapters = sorted(chapters, key=lambda c: c["start"])
    ends = [c["start"] for c in chapters[1:]] + [duration]
    spans = [(c, min(end, duration)) for c, end in zip(chapters, ends)]
    return [(i + 1, c["start"], end, f"{i + 1:02d}-{slug(c['title'])}")
            for i, (c, end) in enumerate(s for s in spans if s[1] > s[0]["start"])]


def duration_of(ffmpeg, video):
    probe = subprocess.run([ffmpeg, "-hide_banner", "-i", str(video)], capture_output=True, text=True)
    match = re.search(r"Duration: (\d+):(\d+):([\d.]+)", probe.stderr)
    if not match:
        raise RuntimeError(f"could not read the duration of {video}")
    hours, minutes, seconds = match.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def main(argv=None):
    import imageio_ffmpeg
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("video", type=Path)
    parser.add_argument("chapters", type=Path, help="JSON file with a 'chapters' list of {start, title}")
    parser.add_argument("output", type=Path)
    args = parser.parse_args(argv)
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    chapters = json.loads(args.chapters.read_text(encoding="utf-8"))["chapters"]
    args.output.mkdir(parents=True, exist_ok=True)
    for number, start, end, stem in chapter_spans(chapters, duration_of(ffmpeg, args.video)):
        out = args.output / f"{stem}.mp4"
        print(f"{number:2d}  {start:7.2f}-{end:7.2f}s  {out}")
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-ss", f"{start:.3f}", "-i", str(args.video),
                        "-t", f"{end - start:.3f}", "-c:v", "libx264", "-crf", "18", "-preset", "medium",
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(out)],
                       check=True)


if __name__ == "__main__":
    main()
