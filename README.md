# Football Quiz

**Clip Studio** turns match footage into silent H.264 quiz clips. **Quiz Arena** plays quiz packs solo, locally or online from Cloudflare. Watch a redacted clip, answer multiple-choice questions with hints, then see the original clip and your points. They share a Flask service bound to the local computer.

| Component | Released version | Open locally |
| --- | --- | --- |
| Clip Studio editor | 0.20.0 | [Cut and export episodes](http://127.0.0.1:8765/) |
| Local service | 0.21.0 | [Check running versions](http://127.0.0.1:8765/health) |
| Quiz Arena | 0.19.0 | [Play a quiz pack](http://127.0.0.1:8765/quiz/) |
| Cloud Worker (API) | 0.12.0 | Quiz Arena at `/quiz/`, the online Clip Studio at `/studio/`; see [cloud/README.md](cloud/README.md) |

On the configured Windows laptop, open **Clip Studio** from Start or the desktop while the service is running. For a fresh checkout, install Python 3.10+, then run the appropriate launcher from the repository root. The editor imports, filters and encodes MP4 and MOV files in Chrome, Edge or Safari with WebCodecs and WebGL2, so FFmpeg is optional; it is only needed for other file types or older browsers.

| Platform | Test and start the service |
| --- | --- |
| Windows PowerShell | `./scripts/local-test.ps1` |
| macOS or Linux | `bash scripts/local-test.sh` |

For everyday use, `./scripts/clip.ps1 start` (Windows) or `bash scripts/clip.sh start` (macOS, Linux) starts the service in the background and `stop` stops it; see [Start and stop in the background](LOCAL-TEST.md#start-and-stop-in-the-background).

Use authorized footage. Mark a start and end on the bottom timeline, choose **Keep as episode**, then review cuts in **Episodes**. **Quiz questions** turns the selected episode into a quiz episode with facts, questions, options and masks, and saves it into a pack. **Finish & export** contains the resolution selector, filters, filename prefix, next MP4 index and ZIP download. The default night-pitch filter darkens grass and lightens players. Quiz Arena plays the bundled sample pack and any pack you put in `quiz-packs/`. **Publish pack to the cloud** uploads a saved pack to the Cloudflare Worker, where anyone with the link plays it on a phone and the server keeps the answers and the score. **Party room** (`/quiz/party` online) puts the clips on one shared screen while up to 16 players answer on their phones, with Classic, Blitz, Teams, Sudden death and Pub rules presets. Answers from online play calibrate each question's difficulty in Clip Studio. **Clip Studio online** (`/studio/` on the same Worker) is the same editor with no local service: sign in with the studio token, open an MP4 or MOV file (it stays in the browser), write questions with the catalog, Wikidata and the Gemini helper, save episodes into an online draft pack and publish it.

- [Clip Studio guide](clip-studio/README.md)
- [Quiz Arena and pack format](quiz-arena/README.md)
- [Cloud: publishing, online play and deployment](cloud/README.md)
- [Local setup and acceptance tests](LOCAL-TEST.md)
- [Release and maintainer handoff](video-filters/docs/football-quiz-handoff.md)
- [Validation journal and benchmarks](clip-studio/JOURNAL.md)
- [Offline video-filter experiments](video-filters/docs/local-cde.md)
