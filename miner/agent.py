#!/usr/bin/env python3
"""TaoPocket testnet miner agent for NetUID 824.

Real process: polls /api/agent every 10s, heartbeats every 30s (HMAC
signed), answers validator challenges (arithmetic + hash proof), and
pauses its work loop when STOP sets enabled=false via dashboard/Telegram.
Env: AGENT_SECRET (required), TAOPOCKET_API, MINER_HOTKEY, MINER_UID.
No wallet keys are used or needed by this agent.
"""
import hashlib, hmac, json, os, re, time, urllib.request

API = os.environ.get("TAOPOCKET_API", "https://taopocket-be-nice-hackathon-and-project.vercel.app/api/agent")
SECRET = os.environ["AGENT_SECRET"].encode()
HOTKEY = os.environ.get("MINER_HOTKEY", "")
UID = os.environ.get("MINER_UID", "")

def get():
    with urllib.request.urlopen(API, timeout=10) as r:
        return json.loads(r.read())

def post(payload):
    raw = json.dumps(payload,separators=(',',':')).encode()
    sig = hmac.new(SECRET, raw, hashlib.sha256).hexdigest()
    req = urllib.request.Request(API, data=raw, method="POST",
        headers={"Content-Type": "application/json", "X-Agent-Signature": sig})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())

def solve(prompt):
    # Challenge format: "What is A + B * C? Reply with the number only."
    m = re.search(r"What is (\d+) \+ (\d+) \* (\d+)", prompt)
    if m:
        a, b, c = map(int, m.groups())
        return str(a + b * c)
    return hashlib.sha256(prompt.encode()).hexdigest()[:16]

def main():
    seq = 0
    last_beat = 0.0
    answered = set()
    print("miner agent starting", flush=True)
    while True:
        try:
            state = get()
            enabled = state.get("enabled", True)
            now = time.time()
            if now - last_beat >= 30:
                seq += 1
                post({"type": "heartbeat", "seq": seq,
                      "minerHotkey": HOTKEY, "minerUid": int(UID) if UID.isdigit() else None})
                last_beat = now
                print(f"heartbeat {seq} enabled={enabled}", flush=True)
            ch = state.get("challenge")
            if enabled and ch and ch["id"] not in answered:
                t0 = time.time()
                answer = solve(ch["prompt"])
                latency = int((time.time() - t0) * 1000)
                post({"type": "task-result", "id": ch["id"],
                      "answer": answer, "latencyMs": latency})
                answered.add(ch["id"])
                print(f"answered {ch['id']} in {latency}ms", flush=True)
        except Exception as e:
            print("miner loop error:", e, flush=True)
        time.sleep(10)

if __name__ == "__main__":
    main()
