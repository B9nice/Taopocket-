#!/usr/bin/env bash
# TaoPocket Option B: 1-minute /api/tick ping loop.
# Keeps the serverless agent heartbeat fresh between watchdog runs.
# The endpoint itself is throttled (writes only when heartbeat is
# stale >35s, a control ack is pending, or a validator round is due)
# and respects user STOP (heartbeat/ack only, no work while stopped),
# so this loop can never override a STOP or force write amplification.
#
# On/off: ./tick-ping.sh on|off|status   (default ON)
# Supervised by ensure-agents.sh (10-minute watchdog revives it
# after a VM restart; gap until then is covered by tick-on-poll).
set -uo pipefail
cd "$(dirname "$0")"

URL="${TAOPOCKET_TICK_URL:-https://taopocket.vercel.app/api/tick}"
FLAG="${TAOPOCKET_TICK_FLAG:-$PWD/.tick-ping-enabled}"
LOG="${TAOPOCKET_TICK_LOG:-/tmp/taopocket-tick-loop.log}"
PIDFILE="${TAOPOCKET_TICK_PIDFILE:-/tmp/taopocket-tick-loop.pid}"
INTERVAL="${TAOPOCKET_TICK_INTERVAL_S:-60}"

echo $$ > "$PIDFILE"
trap 'rm -f "$PIDFILE"' EXIT

log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG"; }

# Cap log size (~512 KB, keep tail) so it never grows unbounded.
trim_log() {
  if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG" 2>/dev/null || echo 0)" -gt 524288 ]; then
    tail -n 500 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
  fi
}

log "tick-loop started pid=$$ interval=${INTERVAL}s url=$URL"
backoff=0
while true; do
  if [ -f "$FLAG" ] && grep -qi '^off' "$FLAG" 2>/dev/null; then
    sleep "$INTERVAL"
    continue
  fi
  resp="$(curl -s --max-time 20 "$URL" 2>/dev/null || true)"
  summary="$(printf '%s' "$resp" | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin); a=d.get("agent") or {}
    print("ticked=%s lifecycle=%s heartbeatAgeS=%s" % (d.get("ticked"), a.get("lifecycle"), a.get("heartbeatAgeS")))
except Exception:
    print("")' 2>/dev/null || true)"
  if [ -n "$summary" ]; then
    log "tick ok $summary"
    backoff=0
    # 60s +/- up to 5s jitter: ordinary, non-bursty cadence.
    sleep $((INTERVAL + RANDOM % 11 - 5))
  else
    backoff=$((backoff == 0 ? 30 : backoff * 2))
    [ "$backoff" -gt 300 ] && backoff=300
    log "tick failed (empty/invalid response), backing off ${backoff}s"
    sleep "$backoff"
  fi
  trim_log
done
