#!/usr/bin/env python3
"""TaoPocket testnet validator agent for NetUID 824.

Real process: about every 100s issues an arithmetic challenge (expected answer
sent only as SHA-256 hash), waits for the miner's signed task-result,
scores correctness + latency + heartbeat freshness, and posts the score.
Weight setting on chain is done with btcli (see README) and the tx is
recorded via WEIGHTS_TX env when available.
Env: AGENT_SECRET, TAOPOCKET_API, VALIDATOR_HOTKEY, VALIDATOR_UID.
"""
import gzip, hashlib, hmac, json, os, random, time, urllib.request

API = os.environ.get("TAOPOCKET_API", "https://taopocket.vercel.app/api/agent?lite=1")
SECRET = os.environ["AGENT_SECRET"].encode()
HOTKEY = os.environ.get("VALIDATOR_HOTKEY", "")
UID = os.environ.get("VALIDATOR_UID", "")

def _request(req):
    last = None
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                data = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    data = gzip.decompress(data)
                return json.loads(data)
        except Exception as e:
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise last

def get():
    req = urllib.request.Request(API, headers={
        "Accept-Encoding": "gzip", "Connection": "close",
        "User-Agent": "taopocket-agent/1.2"})
    return _request(req)

def post(payload):
    raw = json.dumps(payload,separators=(',',':')).encode()
    sig = hmac.new(SECRET, raw, hashlib.sha256).hexdigest()
    req = urllib.request.Request(API, data=raw, method="POST",
        headers={"Content-Type": "application/json", "X-Agent-Signature": sig,
                 "Accept-Encoding": "gzip", "Connection": "close",
                 "User-Agent": "taopocket-agent/1.2"})
    return _request(req)

def main():
    print("validator agent starting", flush=True)
    while True:
        try:
            a, b, c = random.randint(11, 99), random.randint(3, 19), random.randint(2, 12)
            expected = str(a + b * c)
            cid = f"ch-{int(time.time())}"
            post({"type": "challenge", "id": cid,
                  "prompt": f"What is {a} + {b} * {c}? Reply with the number only.",
                  "expectedHash": hashlib.sha256(expected.encode()).hexdigest(),
                  "validatorHotkey": HOTKEY,
                  "validatorUid": int(UID) if UID.isdigit() else None})
            print("challenge", cid, flush=True)
            score, detail = 0, "no answer within 45s"
            for _ in range(5):
                time.sleep(10)
                m = get().get("metrics", {})
                task = m.get("lastTask") or {}
                if task.get("id") == cid:
                    if task.get("correct"):
                        latency = task.get("latencyMs", 9999)
                        score = 100 if latency < 2000 else 92 if latency < 10000 else 80
                        detail = f"correct answer, latency {latency}ms"
                    else:
                        score, detail = 20, "wrong answer"
                    break
            m = get().get("metrics", {})
            if not m.get("fresh"):
                score = min(score, 30)
                detail += "; heartbeat stale"
            if not m.get("enabled"):
                detail += "; miner stopped by operator"
            post({"type": "validator-score", "score": score, "detail": detail,
                  "weightsTx": os.environ.get("WEIGHTS_TX") or None})
            print("score", score, detail, flush=True)
        except Exception as e:
            print("validator loop error:", e, flush=True)
        time.sleep(45)

if __name__ == "__main__":
    main()
