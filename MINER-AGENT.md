# TaoPocket miner agent — new UIDs on NetUID 824

Real testnet mining, no key custody. Your wallet keys/mnemonic never
leave your device/server; TaoPocket only sees your **public hotkey**
and a pairing token (stored server-side as a SHA-256 hash only).

## Flow (Mine tab at https://taopocket.vercel.app/#mine)

1. Create coldkey + hotkey in the browser (mnemonic shown once, paper backup).
2. Claim test TAO from the Taoswap testnet faucet to your coldkey.
3. Register the hotkey on NetUID 824 with your own wallet:
   `btcli subnet register --netuid 824 --network test --wallet.name YOUR_WALLET --wallet.hotkey YOUR_HOTKEY`
4. **Pair my miner** — TaoPocket verifies the hotkey is registered on
   chain, then shows a one-time pairing token + 6-digit Telegram link code.
5. Install + run the agent on any server/computer:

```bash
curl -fsSL https://taopocket.vercel.app/install-agent.sh -o install-agent.sh
TAOPOCKET_HOTKEY=5... TAOPOCKET_TOKEN=tp_... sh install-agent.sh
~/taopocket-agent/run.sh
```

Keep it running (systemd, tmux, or `nohup ~/taopocket-agent/run.sh &`).
The agent (`agent/taopocket-miner.py`, Python 3 stdlib only) heartbeats
every 20s and answers validator challenges; your score appears in the
Mine tab within ~1 minute.

6. Telegram alerts: send `/link CODE` to [@Taopocketbot](https://t.me/Taopocketbot)
   within 30 minutes. You get a ping if your miner stops heartbeating
   (>90s) and when it recovers. `/myminer` shows your miner's status.

## API

- `POST /api/miners {action:"pair", hotkey, coldkey?}` → token + link code
  (409 if the hotkey is not registered on NetUID 824).
- `POST /api/miners {action:"heartbeat", hotkey, token, answer?, challengeId?, latencyMs?}`
  → miner status + next challenge. Token also accepted as `Authorization: Bearer`.
- `GET /api/miners?hotkey=5...` → public status/score/history.
- `GET /api/miners` → paired-miner registry summary.

## Honest limits

- The validator score is TaoPocket's off-chain score (correctness +
  latency + freshness, ~60s rounds). On-chain emission allocation is
  read live from chain and updates at tempo steps; it also depends on
  validator weights, which Validator UID 2 sets in batches — a fresh
  UID may show τ0 allocation until weights include it.
- Test TAO has no cash value. No profit is promised.
- Registration alone does not mine: the agent must stay online.
- Re-pairing rotates the token (old token stops working immediately).
- WhatsApp public control is pending Meta review; Telegram alerts are live.
