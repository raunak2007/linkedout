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
# Set JOIN_CODE=K-XXXXXX to open with the join code: the agent greets you and forgets earlier history.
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
    "${JOIN_CODE:-}"
    "who should I talk to at Anthropic about new-grad ML roles?"
    "get their work email"
    "save them to my contacts"
    "write them a short cold email. I'm a CMU CS student, class of 2028, who builds AI agents"
    "receipt"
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

# Show the agent's conversation, and refuse to record if any other chat is on screen.
digits() { tr -cd '0-9' <<<"$1" | tail -c 11; }
open "imessage://$HANDLE"
sleep 3
check_chat() {
  local shown
  shown=$(osascript -e 'tell application "Messages" to get name of front window' 2>/dev/null || true)
  if [ "$(digits "$shown" | tail -c 10)" != "$(digits "$HANDLE" | tail -c 10)" ]; then
    echo "Messages is not showing the chat with $HANDLE, so nothing was recorded. Open that chat and run again."
    exit 1
  fi
}
check_chat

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
  do script "sleep 0.5; clear; printf '\\\\033[1mLinkedOut live log\\\\033[0m  (Keiki → agent → Monid free endpoints)\\\\n\\\\n'; tail -n 0 -f '$PWD/demo/server.log' | grep --line-buffered -E '📱|🔧|↳|💬'"
  delay 0.5
  set bounds of front window to {$MSG_RIGHT, $SY, $((SX + SW)), $BOTTOM}
end tell
tell application "Messages" to activate
EOF
sleep 2
check_chat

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
REC_START=$(date +%s)
CUES="demo/cues.tsv"; : > "$CUES"   # seconds into the recording: event, message (read by scripts/add-voiceover.py)
cue() { printf '%s\t%s\t%s\n' "$(( $(date +%s) - REC_START ))" "$1" "$2" >> "$CUES"; }
trap 'kill -INT $REC_PID 2>/dev/null || true' EXIT
sleep 3

for msg in "${MESSAGES[@]}"; do
  [ -n "$msg" ] || continue
  echo "→ $msg"
  before=$(marker_time)
  cue sent "$msg"
  send_imessage "$msg"
  # Wait for the agent to finish its reply (up to 3 minutes), then give iMessage time to deliver it.
  for _ in $(seq 1 180); do
    [ "$(marker_time)" != "$before" ] && break
    sleep 1
  done
  [ "$(marker_time)" = "$before" ] && echo "  (no reply marker after 3 min, moving on)"
  cue replied "$msg"
  sleep 7
done

sleep 15   # let the last reply finish arriving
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
