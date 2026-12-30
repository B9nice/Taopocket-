#!/usr/bin/env bash
# TaoPocket agent watchdog: start miner/validator only if not already running.
# Idempotent — safe to run from cron every few minutes and after VM restart.
# Requires AGENT_SECRET in env or ~/workspace/taopocket-testnet/agent-secret.
set -euo pipefail
cd "$(dirname "$0")"
export AGENT_SECRET="${AGENT_SECRET:-$(cat ~/workspace/taopocket-testnet/agent-secret)}"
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
exit 0
