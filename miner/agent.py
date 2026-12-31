#!/usr/bin/env python3
"""TaoPocket testnet miner agent for NetUID 824.

Real process: polls /api/agent every 15s, heartbeats every 30s (HMAC
signed), answers validator challenges (arithmetic + hash proof), and
pauses its work loop when STOP sets enabled=false via dashboard/Telegram.
Env: AGENT_SECRET (required), TAOPOCKET_API, MINER_HOTKEY, MINER_UID.
No wallet keys are used or needed by this agent.
"""
import gzip, hashlib, hmac, json, os, re, time, urllib.request, uuid

API = os.environ.get("TAOPOCKET_API", "https://taopocket.vercel.app/api/agent?lite=1")
SECRET = os.environ["AGENT_SECRET"].encode()
HOTKEY = os.environ.get("MINER_HOTKEY", "")
UID = os.environ.get("MINER_UID", "")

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
    boot_id = uuid.uuid4().hex
    acked_seq = None
    print("miner agent starting", flush=True)
    while True:
        try:
            state = get()
            control = state.get("control") or {}
            enabled = control.get("enabled", state.get("enabled", True))
            command_seq = control.get("commandSeq", 0)
            if acked_seq != command_seq:
                post({"type": "control-ack", "commandSeq": command_seq,
                      "enabled": bool(enabled), "bootId": boot_id})
                acked_seq = command_seq
                print(f"control ack seq={command_seq} enabled={enabled}", flush=True)
            now = time.time()
            if now - last_beat >= 30:
                seq += 1
                post({"type": "heartbeat", "seq": seq, "bootId": boot_id,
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
        time.sleep(15)

if __name__ == "__main__":
    main()
