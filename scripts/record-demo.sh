#!/usr/bin/env bash
# Records the hackathon demo: real iMessages sent from the Messages app to your Keiki line,
# with the agent's live tool log beside them. Output: demo/linkedout-demo.mp4
#
#   scripts/serve.sh                                # in another terminal, leave it running
#   scripts/record-demo.sh +15551234567             # the Keiki line's number (or its email handle)
#   scripts/record-demo.sh +15551234567 my-msgs.txt # optional: one message per line
#
# Before running: open the conversation with that number in Messages (send it "hi" once),
# and give your terminal Screen Recording permission (System Settings > Privacy & Security).
# macOS asks once for permission to control Messages and Terminal: allow it.
set -euo pipefail
cd "$(dirname "$0")/.."

HANDLE="${1:?usage: scripts/record-demo.sh <keiki line number> [messages.txt]}"
MSG_FILE="${2:-}"
SIDEBAR="${SIDEBAR:-320}"     # width of Messages' chat list, in points; cropped out so other chats stay private
MAX_SECONDS="${MAX_SECONDS:-135}"  # X allows 140s videos on free accounts; longer recordings get sped up to fit
MARKER="$PWD/demo/.reply-marker"
mkdir -p demo

if [ -n "$MSG_FILE" ]; then
  MESSAGES=()
  while IFS= read -r line; do [ -n "$line" ] && MESSAGES+=("$line"); done < "$MSG_FILE"
else
  MESSAGES=(
    "find me recruiters at Anthropic in the US"
    "tell me about the second one"
    "get their work email"
    "what's Anthropic hiring for right now?"
    "write a short cold email asking about new-grad ML roles. I'm a CMU CS student who builds AI agents"
  )
fi

grep -q "Ready" demo/server.log 2>/dev/null || { echo "Start scripts/serve.sh first."; exit 1; }

# Screen geometry in points (visible area: below the menu bar, above the Dock).
read -r SX SY SW SH < <(osascript -l JavaScript -e '
ObjC.import("AppKit")
const s = $.NSScreen.mainScreen, f = s.frame, v = s.visibleFrame
const top = f.size.height - (v.origin.y + v.size.height)
;[v.origin.x, top, v.size.width, v.size.height].map(Math.round).join(" ")')
REC_X=$((SX + SIDEBAR)); REC_W=$((SW - SIDEBAR)); HALF=$((REC_W * 11 / 20))
MSG_RIGHT=$((REC_X + HALF)); BOTTOM=$((SY + SH))

echo "Laying out windows…"
osascript <<EOF
tell application "Messages"
  activate
  set bounds of front window to {$SX, $SY, $MSG_RIGHT, $BOTTOM}
end tell
EOF

# The live log, filtered to the readable lines the route and Monid client print.
osascript <<EOF
tell application "Terminal"
  do script "clear; printf '\\\\033[1mLinkedOut live log\\\\033[0m  (Keiki → agent → Monid free endpoints)\\\\n\\\\n'; tail -n 0 -f '$PWD/demo/server.log' | grep --line-buffered -E '📱|🔧|↳|💬'"
  delay 0.5
  set bounds of front window to {$MSG_RIGHT, $SY, $((SX + SW)), $BOTTOM}
  try
    set font size of current settings of selected tab of front window to 13
  end try
end tell
tell application "Messages" to activate
EOF
sleep 2

send_imessage() {
  osascript - "$HANDLE" "$1" <<'EOF'
on run argv
  tell application "Messages"
    set svc to 1st account whose service type = iMessage
    send (item 2 of argv) to participant (item 1 of argv) of svc
  end tell
end run
EOF
}

marker_time() { stat -f %m "$MARKER" 2>/dev/null || echo 0; }

RAW="demo/raw-$(date +%H%M%S).mov"
echo "Recording to $RAW …"
screencapture -v -C -R"$REC_X,$SY,$REC_W,$SH" "$RAW" &
REC_PID=$!
trap 'kill -INT $REC_PID 2>/dev/null || true' EXIT
sleep 3

for msg in "${MESSAGES[@]}"; do
  echo "→ $msg"
  before=$(marker_time)
  send_imessage "$msg"
  # Wait for the agent to finish its reply (up to 3 minutes), then give iMessage time to deliver it.
  for _ in $(seq 1 180); do
    [ "$(marker_time)" != "$before" ] && break
    sleep 1
  done
  [ "$(marker_time)" = "$before" ] && echo "  (no reply marker after 3 min, moving on)"
  sleep 7
done

sleep 3
kill -INT $REC_PID; wait $REC_PID 2>/dev/null || true
trap - EXIT

OUT="demo/linkedout-demo.mp4"
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$RAW" | cut -d. -f1)
SPEED=$(awk -v d="$DUR" -v m="$MAX_SECONDS" 'BEGIN { s = d / m; if (s < 1) s = 1; printf "%.3f", s }')
echo "Raw length ${DUR}s, speed ${SPEED}x → $OUT"
ffmpeg -y -loglevel error -i "$RAW" \
  -vf "setpts=PTS/${SPEED},scale='min(1920,iw)':-2,fps=30" -an \
  -c:v libx264 -pix_fmt yuv420p -crf 20 -movflags +faststart "$OUT"
echo "Done: $PWD/$OUT"
open -R "$OUT"
