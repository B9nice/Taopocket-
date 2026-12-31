#!/usr/bin/env python3
"""TaoPocket miner agent for NetUID 824 (Bittensor testnet).

Runs on YOUR server/computer. Heartbeats to TaoPocket every 20s and
answers validator challenges so your UID gets scored. It needs NO
wallet keys, mnemonic, or coldkey — only your public hotkey address
and the pairing token from the TaoPocket Mine tab.

Env:
  TAOPOCKET_HOTKEY  public hotkey address (5...)
  TAOPOCKET_TOKEN   pairing token shown once in the Mine tab
  TAOPOCKET_API     optional, default https://taopocket.vercel.app/api/miners
"""
import hashlib, json, os, re, sys, time, urllib.request

API = os.environ.get("TAOPOCKET_API", "https://taopocket.vercel.app/api/miners")
HOTKEY = os.environ.get("TAOPOCKET_HOTKEY", "").strip()
TOKEN = os.environ.get("TAOPOCKET_TOKEN", "").strip()

def post(payload):
    req = urllib.request.Request(API, data=json.dumps(payload).encode(),
        method="POST", headers={"Content-Type": "application/json",
        "Authorization": "Bearer " + TOKEN, "User-Agent": "taopocket-miner-agent/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())

def solve(prompt):
    m = re.search(r"What is (\d+) \+ (\d+) \* (\d+)", prompt or "")
    if m:
        a, b, c = map(int, m.groups())
        return str(a + b * c)
    return hashlib.sha256((prompt or "").encode()).hexdigest()[:16]

def main():
    if not HOTKEY or not TOKEN:
        sys.exit("Set TAOPOCKET_HOTKEY and TAOPOCKET_TOKEN (Mine tab -> Pair my miner).")
    print(f"taopocket miner agent starting for hotkey {HOTKEY[:8]}...", flush=True)
    pending = {}
    while True:
        try:
            out = post({"action": "heartbeat", "hotkey": HOTKEY, **pending})
            pending = {}
            m = out.get("miner") or {}
            print(f"heartbeat ok · UID {m.get('uid')} · {m.get('status')} · score {m.get('score')}", flush=True)
            ch = out.get("challenge")
            if ch:
                t0 = time.time()
                answer = solve(ch["prompt"])
                pending = {"answer": answer, "challengeId": ch["id"],
                           "latencyMs": int((time.time() - t0) * 1000)}
        except Exception as e:
            print("agent error (will retry):", e, flush=True)
        time.sleep(20)

if __name__ == "__main__":
    main()
