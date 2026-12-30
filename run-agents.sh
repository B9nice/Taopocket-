#!/usr/bin/env bash
# Start TaoPocket testnet miner + validator agents (NetUID 824).
# Requires AGENT_SECRET in env or ~/workspace/taopocket-testnet/agent-secret.
set -euo pipefail
cd "$(dirname "$0")"
export AGENT_SECRET="${AGENT_SECRET:-$(cat ~/workspace/taopocket-testnet/agent-secret)}"
MINER_HOTKEY=5Ei3HPEdv9AsQ6s91dt9ry6ra3CoaVorxXEShpCuR12F7eVC MINER_UID=1 \
  nohup python3 miner/agent.py > /tmp/taopocket-miner.log 2>&1 &
VALIDATOR_HOTKEY=5CLuES7xcmdV5ZTxCBCZqu7c5WA1V1CYRDNw5XTNgx53Rs5Z VALIDATOR_UID=2 \
  nohup python3 validator/agent.py > /tmp/taopocket-validator.log 2>&1 &
echo "agents started; logs in /tmp/taopocket-*.log"
