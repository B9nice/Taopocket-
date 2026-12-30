#!/usr/bin/env bash
# Start TaoPocket testnet miner + validator agents (NetUID 824), idempotently.
exec "$(dirname "$0")/ensure-agents.sh"
