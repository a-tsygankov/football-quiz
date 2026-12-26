#!/usr/bin/env bash
# Sets the Football Quiz cloud secrets from scripts/cloud-secrets.local.env (macOS / Linux).
#
#   1. GitHub Actions secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (deploys the Worker).
#   2. Worker secrets STUDIO_TOKEN and MEDIA_SECRET (random, made once and kept in the file).
#   3. quiz-packs/cloud.local.json, so Clip Studio can publish.
#
# The Worker secrets need the Worker to exist. On the first run the script starts the
# "Deploy cloud" workflow instead and asks you to run it again when that finishes.
#
# Needs: curl, the GitHub CLI `gh` signed in (gh auth login), openssl or /dev/urandom.
# Usage: scripts/set-cloud-secrets.sh [--repo owner/name] [--no-deploy]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEMPLATE="$ROOT/scripts/cloud-secrets.example.env"
FILE="$ROOT/scripts/cloud-secrets.local.env"
REPO="a-tsygankov/football-quiz"
WORKER="football-quiz"
DEPLOY=1
API="${CF_API_BASE:-https://api.cloudflare.com/client/v4}"   # CF_API_BASE: tests only

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --no-deploy) DEPLOY=0; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

say()  { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

if [ ! -f "$FILE" ]; then
  cp "$TEMPLATE" "$FILE"
  chmod 600 "$FILE" 2>/dev/null || true
  say "Created $FILE"
  say "Fill in CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN there (the file says where to find them), then run this script again."
  exit 0
fi

# Read NAME=value lines without executing the file.
get() { sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$FILE" | tail -n 1 | tr -d '\r' | sed 's/[[:space:]]*$//'; }
put() {  # put NAME value: replace the line, or append it
  local tmp; tmp="$(mktemp)"
  if grep -q "^[[:space:]]*$1[[:space:]]*=" "$FILE"; then
    awk -v k="$1" -v v="$2" 'BEGIN{FS="="} $0 ~ "^[[:space:]]*"k"[[:space:]]*=" {print k"="v; next} {print}' "$FILE" > "$tmp"
  else
    cat "$FILE" > "$tmp"; printf '%s=%s\n' "$1" "$2" >> "$tmp"
  fi
  cat "$tmp" > "$FILE"; rm -f "$tmp"
}
random() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32
  else head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}

ACCOUNT="$(get CLOUDFLARE_ACCOUNT_ID)"
TOKEN="$(get CLOUDFLARE_API_TOKEN)"
[ -n "$ACCOUNT" ] || fail "CLOUDFLARE_ACCOUNT_ID is empty in $FILE."
[ -n "$TOKEN" ]   || fail "CLOUDFLARE_API_TOKEN is empty in $FILE."
command -v curl >/dev/null || fail "curl is not installed."
command -v gh >/dev/null   || fail "The GitHub CLI is not installed: https://cli.github.com, then run: gh auth login"
gh auth status >/dev/null 2>&1 || fail "The GitHub CLI is not signed in. Run: gh auth login"

STUDIO="$(get STUDIO_TOKEN)"; MEDIA="$(get MEDIA_SECRET)"
[ -n "$STUDIO" ] || { STUDIO="$(random)"; put STUDIO_TOKEN "$STUDIO"; say "Made a new STUDIO_TOKEN and saved it in the file."; }
[ -n "$MEDIA" ]  || { MEDIA="$(random)";  put MEDIA_SECRET "$MEDIA";  say "Made a new MEDIA_SECRET and saved it in the file."; }

# Cloudflare API call; the token goes through curl's config on stdin, not the command line.
cf() {  # cf METHOD PATH [JSON]  -> sets CF_STATUS and CF_BODY (call it directly, not in $(...))
  local method="$1" path="$2" data="${3:-}" out; out="$(mktemp)"
  local args=(-sS -o "$out" -w '%{http_code}' -X "$method" "$API$path" -K -)
  if [ -n "$data" ]; then args+=(-H 'Content-Type: application/json' --data-binary "$data"); fi
  CF_STATUS="$(printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl "${args[@]}")" || CF_STATUS=000
  CF_BODY="$(cat "$out")"; rm -f "$out"
}

say "Checking the Cloudflare token..."
cf GET "/accounts/$ACCOUNT/tokens/verify"
if [ "$CF_STATUS" != 200 ]; then cf GET "/user/tokens/verify"; fi
[ "$CF_STATUS" = 200 ] && printf '%s' "$CF_BODY" | grep -q '"status":[[:space:]]*"active"' \
  || fail "Cloudflare did not accept CLOUDFLARE_API_TOKEN (HTTP $CF_STATUS). Check the token and that it is active."
cf GET "/accounts/$ACCOUNT/workers/scripts"
[ "$CF_STATUS" = 200 ] || fail "The token can't list Workers in account $ACCOUNT (HTTP $CF_STATUS). Check CLOUDFLARE_ACCOUNT_ID and the token's Workers Scripts permission."
say "  Token works for account $ACCOUNT."

say "Setting GitHub secrets on $REPO..."
printf '%s' "$TOKEN"   | gh secret set CLOUDFLARE_API_TOKEN --repo "$REPO" >/dev/null
printf '%s' "$ACCOUNT" | gh secret set CLOUDFLARE_ACCOUNT_ID --repo "$REPO" >/dev/null
say "  CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are set."

cf GET "/accounts/$ACCOUNT/workers/scripts/$WORKER/settings"
if [ "$CF_STATUS" = 404 ]; then
  say "The Worker '$WORKER' is not deployed yet, so its secrets can't be set."
  if [ "$DEPLOY" = 1 ]; then
    gh workflow run deploy-cloud.yml --repo "$REPO" --ref main
    say "Started the Deploy cloud workflow: https://github.com/$REPO/actions/workflows/deploy-cloud.yml"
    say "Run this script again when it has finished (about 3 minutes)."
  else
    say "Deploy it (Actions, Deploy cloud, Run workflow), then run this script again."
  fi
  exit 0
fi
[ "$CF_STATUS" = 200 ] || fail "Could not read the Worker '$WORKER' (HTTP $CF_STATUS)."

say "Setting Worker secrets..."
for pair in "STUDIO_TOKEN:$STUDIO" "MEDIA_SECRET:$MEDIA"; do
  name="${pair%%:*}"; value="${pair#*:}"
  cf PUT "/accounts/$ACCOUNT/workers/scripts/$WORKER/secrets" \
    "{\"name\":\"$name\",\"text\":\"$value\",\"type\":\"secret_text\"}"
  case "$CF_STATUS" in 2??) ;; *) fail "Cloudflare refused the Worker secret $name (HTTP $CF_STATUS).";; esac
done
say "  STUDIO_TOKEN and MEDIA_SECRET are set."
# Optional: the online studio's AI helper. The key from this file, else the local helper's.
GEMINI="$(get GEMINI_API_KEY)"
if [ -z "$GEMINI" ] && [ -f "$ROOT/clip-studio/ai.local.env" ]; then
  GEMINI="$(sed -n 's/^GEMINI_API_KEY=//p' "$ROOT/clip-studio/ai.local.env" | tail -1 | tr -d '\r"'"'"' ')"
fi
if [ -n "$GEMINI" ]; then
  case "$GEMINI" in *[!A-Za-z0-9._-]*) fail "GEMINI_API_KEY has unexpected characters.";; esac
  cf PUT "/accounts/$ACCOUNT/workers/scripts/$WORKER/secrets" "{\"name\":\"GEMINI_API_KEY\",\"text\":\"$GEMINI\",\"type\":\"secret_text\"}"
  case "$CF_STATUS" in 2??) ;; *) fail "Cloudflare refused the Worker secret GEMINI_API_KEY (HTTP $CF_STATUS).";; esac
  say "  GEMINI_API_KEY is set: the online studio's AI helper is on."
else
  say "  No GEMINI_API_KEY: the online studio works without its AI helper. Add the key to $FILE and run again to turn it on."
fi

URL="$(get CLOUD_URL)"
if [ -z "$URL" ]; then
  cf GET "/accounts/$ACCOUNT/workers/subdomain"
  sub="$(printf '%s' "$CF_BODY" | sed -n 's/.*"subdomain":[[:space:]]*"\([^"]*\)".*/\1/p')"
  [ -n "$sub" ] || fail "Could not read your workers.dev subdomain. Set CLOUD_URL in $FILE."
  URL="https://$WORKER.$sub.workers.dev"
fi
URL="${URL%/}"

mkdir -p "$ROOT/quiz-packs"
printf '{"url": "%s", "token": "%s"}\n' "$URL" "$STUDIO" > "$ROOT/quiz-packs/cloud.local.json"
chmod 600 "$ROOT/quiz-packs/cloud.local.json" 2>/dev/null || true
say "Saved quiz-packs/cloud.local.json for Clip Studio ($URL). Restart the Clip Studio service to use it."

if health="$(curl -sS --max-time 15 "$URL/api/health")"; then
  say "Live health: $health"
else
  say "Could not reach $URL/api/health yet. Workers can take a minute to appear."
fi
say "Done."
