# Football Quiz — local test suite

Clip Studio 0.2.0 and Quiz Arena 0.1.0 share a loopback-only Flask service (0.2.0). See [LOCAL-TEST.md](LOCAL-TEST.md) for Windows/macOS/Linux setup, tests and limitations. Run `bash scripts/local-test.sh` or `powershell -ExecutionPolicy Bypass -File scripts/local-test.ps1` from the repo root. Editor `/`, quiz `/quiz/`, health `/health` on 127.0.0.1:8765. Quiz uses three sample text clues and synthetic pitch; footage integration and multiplayer are not implemented. Use authorized footage only.
