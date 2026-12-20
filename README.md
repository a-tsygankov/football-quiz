# Football Quiz

**Clip Studio** turns match footage into silent H.264 quiz clips. **Quiz Arena** plays quiz packs solo. Watch a redacted clip, answer multiple-choice questions with hints, then see the original clip and your points. They share a Flask service bound to the local computer.

| Component | Released version | Open locally |
| --- | --- | --- |
| Clip Studio editor | 0.7.0 | [Cut and export episodes](http://127.0.0.1:8765/) |
| Local service | 0.8.0 | [Check running versions](http://127.0.0.1:8765/health) |
| Quiz Arena | 0.2.0 | [Play a quiz pack](http://127.0.0.1:8765/quiz/) |

On the configured Windows laptop, open **Clip Studio** from Start or the desktop while the service is running. For a fresh checkout, install Python 3.10+, FFmpeg and ffprobe, then run the appropriate launcher from the repository root.

| Platform | Test and start the service |
| --- | --- |
| Windows PowerShell | `./scripts/local-test.ps1` |
| macOS or Linux | `bash scripts/local-test.sh` |

Use authorized footage. Mark a start and end on the bottom timeline, choose **Keep as episode**, then review cuts in **Episodes**. **Quiz questions** turns the selected episode into a quiz episode with facts, questions, options and masks, and saves it into a pack. **Finish & export** contains the resolution selector, filters, filename prefix, next MP4 index and ZIP download. The default night-pitch filter darkens grass and lightens players. Quiz Arena plays the bundled sample pack and any pack you put in `quiz-packs/`.

- [Clip Studio guide](clip-studio/README.md)
- [Quiz Arena and pack format](quiz-arena/README.md)
- [Local setup and acceptance tests](LOCAL-TEST.md)
- [Release and maintainer handoff](video-filters/docs/football-quiz-handoff.md)
- [Validation journal and benchmarks](clip-studio/JOURNAL.md)
- [Offline video-filter experiments](video-filters/docs/local-cde.md)
