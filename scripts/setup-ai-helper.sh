#!/usr/bin/env bash
# Sets up the Clip Studio AI helper on macOS (and Linux): installs Anthropic's `ant` CLI and signs in.
#
# The AI helper (clip-studio/ai_helper.py) calls Claude from the local service. It needs a
# Claude Console credential on this machine: a browser sign-in made with `ant auth login`
# (the default) or an ANTHROPIC_API_KEY environment variable.
#
# Usage:
#   scripts/setup-ai-helper.sh [--method auto|brew|go|release] [--api-key] [--skip-login]
#
#   --method auto     (default) use an existing Anthropic `ant`; else Homebrew, then Go, then the release archive
#   --method brew     brew install anthropics/tap/ant >&2
#   --method go       go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest
#   --method release  download the latest release from GitHub into ~/.local/bin
#   --api-key         use an API key instead of the browser sign-in (asked for, not echoed)
#   --skip-login      only install the CLI
#
# Usage is billed to the Console organization you pick when you sign in.
set -euo pipefail

REPO="anthropics/anthropic-cli"
METHOD="auto"
USE_KEY=0
SKIP_LOGIN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --method) METHOD="${2:-}"; shift 2 ;;
    --method=*) METHOD="${1#*=}"; shift ;;
    --api-key) USE_KEY=1; shift ;;
    --skip-login) SKIP_LOGIN=1; shift ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done
case "$METHOD" in auto|brew|go|release) ;; *) echo "--method must be auto, brew, go or release" >&2; exit 2 ;; esac

# Messages go to stderr so the install functions can return a path on stdout.
step() { printf '\n\033[36m==> %s\033[0m\n' "$1" >&2; }
note() { printf '    %s\n' "$1" >&2; }
warn() { printf '    \033[33m! %s\033[0m\n' "$1" >&2; }
die()  { printf '\033[31mError: %s\033[0m\n' "$1" >&2; exit 1; }

# Anthropic's CLI prints "ant version X.Y.Z"; Apache Ant prints "Apache Ant(TM) version ...".
is_anthropic_ant() {
  [ -n "${1:-}" ] && [ -x "$1" ] && "$1" --version 2>/dev/null | grep -Eq '^ant version [0-9]'
}
ant_version() { "$1" --version 2>/dev/null | sed -n 's/^ant version //p' | head -1; }

go_bin_dir() {
  if command -v go >/dev/null 2>&1; then
    local gobin; gobin="$(go env GOBIN)"
    if [ -n "$gobin" ]; then echo "$gobin"; else echo "$(go env GOPATH)/bin"; fi
  else
    echo "$HOME/go/bin"
  fi
}

find_anthropic_ant() {
  local c candidates=()
  # every `ant` on PATH, in order
  local IFS=:
  for d in $PATH; do [ -n "$d" ] && candidates+=("$d/ant"); done
  unset IFS
  candidates+=("$HOME/.local/bin/ant" "$(go_bin_dir)/ant" /opt/homebrew/bin/ant /usr/local/bin/ant)
  for c in "${candidates[@]}"; do
    if is_anthropic_ant "$c"; then echo "$c"; return 0; fi
  done
  return 1
}

install_brew() {
  command -v brew >/dev/null 2>&1 || die "Homebrew is not installed (https://brew.sh). Try --method release."
  note "Running brew install anthropics/tap/ant ..."
  brew install anthropics/tap/ant >&2
  echo "$(brew --prefix)/bin/ant"
}

install_go() {
  command -v go >/dev/null 2>&1 || die "Go is not installed (https://go.dev/dl/). Try --method release."
  note "Running go install ..."
  go install 'github.com/anthropics/anthropic-cli/v2/cmd/ant@latest' >&2
  echo "$(go_bin_dir)/ant"
}

install_release() {
  local os arch kind ext
  case "$(uname -s)" in
    Darwin) os=macos; ext=zip ;;
    Linux)  os=linux; ext=tar.gz ;;
    *) die "Unsupported OS $(uname -s). On Windows run scripts/setup-ai-helper.ps1." ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch=amd64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) die "Unsupported CPU $(uname -m)." ;;
  esac
  kind="_${os}_${arch}.${ext}"

  note "Looking up the latest release of $REPO ..."
  local json tag url sums_url
  json="$(curl -fsSL -H 'User-Agent: football-quiz-setup' "https://api.github.com/repos/$REPO/releases/latest")"
  tag="$(printf '%s' "$json" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1)"
  url="$(printf '%s' "$json" | grep -o '"browser_download_url": *"[^"]*'"$kind"'"' | sed 's/.*"\(https[^"]*\)"/\1/' | head -1)"
  sums_url="$(printf '%s' "$json" | grep -o '"browser_download_url": *"[^"]*checksums\.txt"' | sed 's/.*"\(https[^"]*\)"/\1/' | head -1)"
  [ -n "$url" ] || die "Release $tag has no $os/$arch archive. See https://github.com/$REPO/releases"

  local tmp name
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' RETURN
  name="${url##*/}"
  note "Downloading $name ($tag) ..."
  curl -fsSL -o "$tmp/$name" "$url"

  if [ -n "$sums_url" ]; then
    curl -fsSL -o "$tmp/checksums.txt" "$sums_url"
    local expected actual
    expected="$(awk -v n="$name" '$2==n || $2=="*"n {print $1}' "$tmp/checksums.txt" | head -1)"
    [ -n "$expected" ] || die "checksums.txt has no entry for $name"
    if command -v shasum >/dev/null 2>&1; then actual="$(shasum -a 256 "$tmp/$name" | awk '{print $1}')"
    else actual="$(sha256sum "$tmp/$name" | awk '{print $1}')"; fi
    [ "$expected" = "$actual" ] || die "SHA-256 mismatch for $name: expected $expected, got $actual"
    note "SHA-256 checksum verified."
  else
    warn "The release lists no checksums file; skipping the checksum check."
  fi

  mkdir -p "$tmp/unpacked"
  if [ "$ext" = zip ]; then unzip -q "$tmp/$name" -d "$tmp/unpacked"; else tar -xzf "$tmp/$name" -C "$tmp/unpacked"; fi
  local bin; bin="$(find "$tmp/unpacked" -type f -name ant | head -1)"
  [ -n "$bin" ] || die "No ant binary in $name"
  mkdir -p "$HOME/.local/bin"
  install -m 0755 "$bin" "$HOME/.local/bin/ant"
  # Downloaded with curl, so macOS adds no quarantine flag; clear it anyway in case.
  [ "$os" = macos ] && xattr -d com.apple.quarantine "$HOME/.local/bin/ant" 2>/dev/null || true
  echo "$HOME/.local/bin/ant"
}

shell_rc() {
  case "${SHELL:-}" in
    */bash) if [ "$(uname -s)" = Darwin ]; then echo "$HOME/.bash_profile"; else echo "$HOME/.bashrc"; fi ;;
    *) echo "$HOME/.zshrc" ;;
  esac
}

ensure_on_path() {
  local dir="$1"
  case ":$PATH:" in *":$dir:"*) return 0 ;; esac
  local rc; rc="$(shell_rc)"
  if ! grep -qs "$dir" "$rc"; then
    printf '\n# Anthropic CLI (football-quiz setup)\nexport PATH="%s:$PATH"\n' "$dir" >> "$rc"
    note "Added $dir to PATH in $rc (new terminals pick it up)."
  fi
  export PATH="$dir:$PATH"
}

# 1. Find or install the CLI ---------------------------------------------------------------
step "Anthropic CLI (ant)"
ANT=""
if [ "$METHOD" = auto ]; then ANT="$(find_anthropic_ant || true)"; fi
if [ -n "$ANT" ]; then
  note "Found $ANT (version $(ant_version "$ANT"))."
else
  m="$METHOD"
  if [ "$m" = auto ]; then
    if [ "$(uname -s)" = Darwin ] && command -v brew >/dev/null 2>&1; then m=brew
    elif command -v go >/dev/null 2>&1; then m=go
    else m=release; fi
  fi
  case "$m" in
    brew) ANT="$(install_brew)" ;;
    go) ANT="$(install_go)"; ensure_on_path "$(dirname "$ANT")" ;;
    release) ANT="$(install_release)"; ensure_on_path "$(dirname "$ANT")" ;;
  esac
fi
is_anthropic_ant "$ANT" || die "$ANT does not look like Anthropic's CLI."
note "Using $ANT (version $(ant_version "$ANT"))."

# 2. Apache Ant clash ----------------------------------------------------------------------
FIRST="$(command -v ant || true)"
if [ -n "$FIRST" ] && ! is_anthropic_ant "$FIRST"; then
  warn "The first 'ant' on PATH is $FIRST, which is not Anthropic's CLI (probably Apache Ant)."
  warn "Both keep working. Call Anthropic's CLI by its full path:  $ANT auth status"
  warn "or add an alias to your shell profile:  alias claude-ant='$ANT'"
fi

if [ "$SKIP_LOGIN" = 1 ]; then
  step "Done (sign-in skipped)"
  note "Sign in later with:  $ANT auth login"
  exit 0
fi

# 3. Credential ----------------------------------------------------------------------------
if [ "$USE_KEY" = 1 ]; then
  step "API key"
  note "Create a key at https://platform.claude.com/keys/api-keys, then paste it here."
  printf '    ANTHROPIC_API_KEY: '
  IFS= read -rs KEY; echo
  case "$KEY" in sk-ant-*) ;; *) die "That does not look like an Anthropic API key (sk-ant-...)." ;; esac
  rc="$(shell_rc)"
  touch "$rc"
  # Replace an earlier line from this script, keep everything else.
  grep -v '^export ANTHROPIC_API_KEY=.*# football-quiz setup$' "$rc" > "$rc.tmp" || true
  printf 'export ANTHROPIC_API_KEY="%s"  # football-quiz setup\n' "$KEY" >> "$rc.tmp"
  mv "$rc.tmp" "$rc"; chmod 600 "$rc"
  export ANTHROPIC_API_KEY="$KEY"
  note "Saved ANTHROPIC_API_KEY in $rc. It overrides any 'ant auth login' sign-in."
else
  if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
    warn "ANTHROPIC_API_KEY is set in this shell; it overrides the browser sign-in. Unset it to use the sign-in."
  fi
  step "Sign in (ant auth login)"
  note "A browser tab opens. Sign in with your Claude Console account (platform.claude.com, not claude.ai),"
  note "pick the organization and workspace to bill, and approve. Paste nothing into any chat."
  "$ANT" auth login || die "ant auth login failed. Run it again, or use --api-key."
fi

# 4. Check ---------------------------------------------------------------------------------
step "Status"
"$ANT" auth status
step "Checking the credential (ant models list, free)"
if "$ANT" models list >/dev/null 2>&1; then
  note "Credential accepted."
else
  warn "The API refused the credential. Run  $ANT models list  to see why."
fi

step "Next"
note "Restart the Clip Studio service in a NEW terminal so it picks up the credential."
note "If Claude Code warns that its own login is expiring, run /login there first, or it may switch to this Console sign-in and bill that organization."
