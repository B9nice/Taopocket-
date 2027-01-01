#!/usr/bin/env bash
# TaoPocket agent watchdog: start miner/validator only if not already running.
# Idempotent — safe to run from cron every few minutes and after VM restart.
# Requires AGENT_SECRET in env or ~/workspace/taopocket-testnet/agent-secret.
set -euo pipefail
cd "$(dirname "$0")"
export AGENT_SECRET="${AGENT_SECRET:-$(cat ~/workspace/taopocket-testnet/agent-secret)}"

# Stale-heartbeat detection: processes alive but heartbeat old = wedged
# (e.g. network reads failing). Restart both agents in that case.
STALE_AFTER_S="${TAOPOCKET_STALE_AFTER_S:-150}"
age="$(curl -s --max-time 15 "https://taopocket.vercel.app/api/agent?lite=1" 2>/dev/null | python3 -c 'import json,sys
try:
    print(json.load(sys.stdin)["metrics"].get("heartbeatAgeS") or "")
except Exception:
    print("")' 2>/dev/null || true)"
if [ -z "$age" ] || { [ -n "$age" ] && [ "$age" -gt "$STALE_AFTER_S" ] 2>/dev/null; }; then
  if pgrep -f "python3 (miner|validator)/agent.py" >/dev/null; then
    echo "heartbeat stale (${age}s > ${STALE_AFTER_S}s) with agents running; restarting"
    pkill -f "python3 miner/agent.py" || true
    pkill -f "python3 validator/agent.py" || true
    sleep 2
  fi
fi

started=0
if ! pgrep -f "python3 miner/agent.py" >/dev/null; then
  MINER_HOTKEY=5Ei3HPEdv9AsQ6s91dt9ry6ra3CoaVorxXEShpCuR12F7eVC MINER_UID=1 \
    nohup python3 miner/agent.py >> /tmp/taopocket-miner.log 2>&1 &
  echo "miner agent restarted (pid $!)"
  started=1
fi
if ! pgrep -f "python3 validator/agent.py" >/dev/null; then
  VALIDATOR_HOTKEY=5CLuES7xcmdV5ZTxCBCZqu7c5WA1V1CYRDNw5XTNgx53Rs5Z VALIDATOR_UID=2 \
    nohup python3 validator/agent.py >> /tmp/taopocket-validator.log 2>&1 &
  echo "validator agent restarted (pid $!)"
  started=1
fi
[ "$started" -eq 0 ] && echo "agents already running"

# Option B: keep the 1-minute /api/tick ping loop alive alongside the
# agents. It respects the tick-ping.sh on/off flag internally, so
# starting it here never forces pings while switched off.
if ! pgrep -f "tick-loop\.sh" >/dev/null; then
  nohup bash tick-loop.sh >> /tmp/taopocket-tick-loop.out 2>&1 &
  echo "tick loop restarted (pid $!)"
else
  echo "tick loop already running"
fi
exit 0
