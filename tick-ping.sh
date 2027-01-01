#!/usr/bin/env bash
# TaoPocket tick-ping on/off switch (Option B).
# Usage: ./tick-ping.sh on | off | status
# Default is ON. OFF pauses the 1-minute ping (watchdog + tick-on-poll
# still run); turn it back ON for recording/judging windows.
set -euo pipefail
cd "$(dirname "$0")"
FLAG="${TAOPOCKET_TICK_FLAG:-$PWD/.tick-ping-enabled}"
LOG="${TAOPOCKET_TICK_LOG:-/tmp/taopocket-tick-loop.log}"

case "${1:-status}" in
  on)
    echo "on" > "$FLAG"
    echo "tick ping ON (loop picks this up within a minute; ensure-agents.sh starts the loop if needed)"
    ;;
  off)
    echo "off" > "$FLAG"
    echo "tick ping OFF (10-minute watchdog and tick-on-poll still active)"
    ;;
  status)
    state="on (default)"
    [ -f "$FLAG" ] && state="$(cat "$FLAG")"
    echo "tick ping: $state"
    if pgrep -f "tick-loop\.sh" >/dev/null; then
      echo "loop: running (pid $(pgrep -f 'tick-loop\.sh' | head -1))"
    else
      echo "loop: not running (watchdog will start it within 10 minutes, or run ./ensure-agents.sh)"
    fi
    [ -f "$LOG" ] && tail -n 3 "$LOG" || true
    ;;
  *)
    echo "Usage: $0 on|off|status" >&2
    exit 2
    ;;
esac
