// Lightweight per-user workspaces, no signup friction:
// POST {action:"create", name} -> {workspaceId, token} (token shown once,
// only its SHA-256 hash is stored in private Blob/KV).
// POST {action:"subscribe-alerts", workspaceId, token, chatId}
// GET  ?workspaceId=&token= -> workspace summary (alert chats count).
import crypto from "node:crypto";
const BLOB_PATH = "taopocket/workspaces.json";
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
let blobP = null;
const blobSdk = () => (blobP ||= import("@vercel/blob"));
async function load() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return {};
  try {
    const { get } = await blobSdk();
    const r = await get(BLOB_PATH, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return {};
    return JSON.parse(await new Response(r.stream).text() || "{}");
  } catch { return {}; }
}
async function save(all) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false;
  const { put } = await blobSdk();
  await put(BLOB_PATH, JSON.stringify(all), {
    access: "private", addRandomSuffix: false, allowOverwrite: true,
    contentType: "application/json", cacheControlMaxAge: 0,
  });
  return true;
}
async function body(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const all = await load();
  if (req.method === "GET") {
    const id = String(req.query?.workspaceId || "");
    const token = String(req.query?.token || "");
    const ws = all[id];
    if (!ws || ws.tokenHash !== sha(token)) return res.status(401).json({ ok: false, error: "Bad workspace token." });
    return res.status(200).json({ ok: true, workspace: { id, name: ws.name, createdAt: ws.createdAt, alertChats: ws.alertChats.length, netuid: 824 } });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method not allowed." });
  const b = await body(req).catch(() => ({}));
  if (b.action === "create") {
    const id = "ws_" + crypto.randomBytes(6).toString("hex");
    const token = crypto.randomBytes(24).toString("hex");
    all[id] = { name: String(b.name || "My workspace").slice(0, 60), tokenHash: sha(token), alertChats: [], createdAt: new Date().toISOString() };
    const persisted = await save(all);
    return res.status(200).json({ ok: true, workspaceId: id, token, persisted, note: "Save this token; it is shown once and only its hash is stored." });
  }
  if (b.action === "subscribe-alerts") {
    const ws = all[String(b.workspaceId || "")];
    if (!ws || ws.tokenHash !== sha(b.token || "")) return res.status(401).json({ ok: false, error: "Bad workspace token." });
    const chatId = String(b.chatId || "");
    if (!/^-?\d+$/.test(chatId)) return res.status(400).json({ ok: false, error: "chatId must be a Telegram chat id." });
    if (!ws.alertChats.includes(chatId)) ws.alertChats.push(chatId);
    await save(all);
    return res.status(200).json({ ok: true, alertChats: ws.alertChats.length });
  }
  return res.status(400).json({ ok: false, error: "Unknown action." });
}
