#!/bin/sh
# TaoPocket miner-agent installer (NetUID 824, Bittensor testnet).
# Usage on your server/computer:
#   TAOPOCKET_HOTKEY=5... TAOPOCKET_TOKEN=tp_... sh install-agent.sh
# No wallet keys or mnemonic are needed or asked for. The agent only
# heartbeats with your public hotkey + pairing token.
set -eu
: "${TAOPOCKET_HOTKEY:?Set TAOPOCKET_HOTKEY to your public hotkey address}"
: "${TAOPOCKET_TOKEN:?Set TAOPOCKET_TOKEN to the pairing token from the Mine tab}"
DIR="${TAOPOCKET_DIR:-$HOME/taopocket-agent}"
mkdir -p "$DIR"
curl -fsSL "https://taopocket.vercel.app/agent/taopocket-miner.py" -o "$DIR/taopocket-miner.py"
cat > "$DIR/run.sh" <<EOF
#!/bin/sh
export TAOPOCKET_HOTKEY="$TAOPOCKET_HOTKEY"
export TAOPOCKET_TOKEN="$TAOPOCKET_TOKEN"
exec python3 "$DIR/taopocket-miner.py"
EOF
chmod 700 "$DIR/run.sh" "$DIR/taopocket-miner.py"
echo "Installed to $DIR"
echo "Start it:  $DIR/run.sh"
echo "Keep it running (systemd/tmux/nohup). First heartbeat + score appear in the Mine tab within ~1 minute."
echo "Telegram alerts: send the 6-digit link code to @Taopocketbot as: /link CODE"
