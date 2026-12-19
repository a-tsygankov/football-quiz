# Clip Studio v0.1
Local-first prototype. Python 3.10+, FFmpeg and ffprobe on PATH. Install: pip install flask opencv-python numpy yt-dlp. Run: python app.py from this folder; open http://127.0.0.1:8765.
Use only footage you own or are authorized to download and edit. URL import is subject to YouTube availability and permissions; local upload is the fallback.
Workflow: import, preview, choose start/end seconds, crop edges in percent, select night pitch (default), neutral uniforms or grayscale, export silent H.264 MP4. Crop removes edge overlays; moving shirt numbers/faces are not reliably anonymized. The shaded preset is a reconstruction, not original December 8 code. HSV thresholds are approximate and may affect other objects. No GPU required.
Prototype processes synchronously, no production hosting. Server binds loopback only. Temporary work directory is removed on process exit under normal shutdown. Do not expose to network. 
Acceptance: synthetic color fixture, output duration/dimensions, audio absent, invalid crop/time rejected, real authorized clip comparison, mobile browser preview. See JOURNAL.md for actual verification.
