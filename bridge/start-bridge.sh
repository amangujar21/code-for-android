#!/data/data/com.termux/files/usr/bin/sh
# Starts the bridge in the background if it is not already running, and keeps it running:
# a small supervisor loop restarts node whenever it exits (a crash, or Android killing it).
# Called by setup and by the app (Termux RUN_COMMAND intent). --restart replaces a running bridge.
BRIDGE_HOME="$HOME/.claude-bridge"
LOG="$BRIDGE_HOME/bridge.log"
PIDFILE="$BRIDGE_HOME/bridge.pid"

if [ "$1" = "--supervise" ]; then
  child=""
  trap '[ -n "$child" ] && kill "$child" 2>/dev/null; exit 0' TERM INT HUP
  delay=1
  while :; do
    # Keep one older log around and stop either from growing without limit.
    if [ -f "$LOG" ] && [ "$(wc -c <"$LOG")" -gt 1048576 ]; then mv -f "$LOG" "$LOG.1"; fi
    started=$(date +%s)
    echo "--- bridge starting $(date)" >>"$LOG"
    node server.js >>"$LOG" 2>&1 &
    child=$!
    wait "$child"
    code=$?
    child=""
    echo "--- bridge exited with code $code $(date)" >>"$LOG"
    # Back off when it keeps failing straight away (a bad config, say); reset after a good run.
    if [ $(($(date +%s) - started)) -gt 60 ]; then delay=1; else delay=$((delay * 2)); fi
    [ "$delay" -gt 30 ] && delay=30
    sleep "$delay"
  done
fi

PORT="$(sed -n 's/.*"port"[^0-9]*\([0-9]*\).*/\1/p' "$BRIDGE_HOME/config.json" 2>/dev/null)"
PORT="${PORT:-8765}"

if [ "$1" != "--restart" ] && curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  exit 0
fi

# Not answering (or asked to restart): replace whatever is left, which may be a supervisor waiting to retry.
if [ -f "$PIDFILE" ]; then
  kill "$(cat "$PIDFILE")" 2>/dev/null
  sleep 1
fi

cd "$BRIDGE_HOME/app" || exit 1
# The bridge spawns the glibc-patched claude binary, which cannot load termux-exec's preload.
# Claude Code's bundled ripgrep is a plain linux binary; Termux's own ripgrep is installed instead.
# The bridge takes Termux's wake lock itself while a session is live.
nohup env -u LD_PRELOAD USE_BUILTIN_RIPGREP=0 sh "$BRIDGE_HOME/app/start-bridge.sh" --supervise >/dev/null 2>&1 &
echo $! >"$PIDFILE"
