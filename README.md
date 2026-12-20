# Football Quiz

**Clip Studio** turns match footage into silent H.264 quiz clips. **Quiz Arena** runs a solo challenge with three sample text clues and a synthetic pitch. They share a Flask service bound to the local computer.

| Component | Released version | Open locally |
| --- | --- | --- |
| Clip Studio editor | 0.5.0 | [Cut and export episodes](http://127.0.0.1:8765/) |
| Local service | 0.5.1 | [Check running versions](http://127.0.0.1:8765/health) |
| Quiz Arena | 0.1.1 | [Play the sample quiz](http://127.0.0.1:8765/quiz/) |

On the configured Windows laptop, open **Clip Studio** from Start or the desktop while the service is running. For a fresh checkout, install Python 3.10+, FFmpeg and ffprobe, then run the appropriate launcher from the repository root.

| Platform | Test and start the service |
| --- | --- |
| Windows PowerShell | `./scripts/local-test.ps1` |
| macOS or Linux | `bash scripts/local-test.sh` |

Use authorized footage. Mark a start and end on the bottom timeline, choose **Keep as episode**, then review cuts in **Episodes**. **Finish & export** contains the resolution selector, filters, filename prefix, next MP4 index and ZIP download. The default night-pitch filter darkens grass and lightens players. Quiz Arena uses its own sample clues.

- [Clip Studio guide](clip-studio/README.md)
- [Local setup and acceptance tests](LOCAL-TEST.md)
- [Release and maintainer handoff](video-filters/docs/football-quiz-handoff.md)
- [Validation journal and benchmarks](clip-studio/JOURNAL.md)
- [Offline video-filter experiments](video-filters/docs/local-cde.md)
