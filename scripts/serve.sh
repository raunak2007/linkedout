#!/usr/bin/env bash
# Runs LinkedOut locally and connects it to your Keiki agent:
#   1. starts the Next.js app on :3000 (log: demo/server.log)
#   2. opens a public tunnel with `keiki dev` (needs cloudflared)
#   3. points the agent in keiki.json at <tunnel>/api/keiki
# Run `npx @onkeiki/cli init` once first so keiki.json and KEIKI_SIGNING_SECRET exist.
# Ctrl+C stops everything.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p demo
PORT="${PORT:-3000}"

[ -f keiki.json ] || { echo "No keiki.json yet. Run once: npx @onkeiki/cli init"; exit 1; }
AGENT_ID=$(node -e 'const j=require("./keiki.json");console.log(j.agentId??j.agent?.id??j.agent??"")')
[ -n "$AGENT_ID" ] || { echo "Could not read the agent id from keiki.json"; cat keiki.json; exit 1; }

pids=()
cleanup() { kill "${pids[@]}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

export DEMO_MARKER="$PWD/demo/.reply-marker"
export MONID_LOG=1
: > demo/server.log
npx next dev -p "$PORT" >> demo/server.log 2>&1 &
pids+=($!)

: > demo/tunnel.log
npx -y @onkeiki/cli dev --port "$PORT" > demo/tunnel.log 2>&1 &
pids+=($!)

echo "Waiting for the tunnel…"
URL=""
for _ in $(seq 1 60); do
  URL=$(grep -oE 'https://[a-zA-Z0-9.-]+\.(trycloudflare\.com|ngrok[a-z.-]*)' demo/tunnel.log | head -1 || true)
  [ -n "$URL" ] && break
  sleep 1
done
[ -n "$URL" ] || { echo "Tunnel did not start:"; cat demo/tunnel.log; exit 1; }
echo "Tunnel: $URL"

npx -y @onkeiki/cli init --agent "$AGENT_ID" --dispatch-url "$URL/api/keiki" --skip-install --yes
echo
echo "LinkedOut is live. Text your Keiki line. Live log: tail -f demo/server.log"
wait
