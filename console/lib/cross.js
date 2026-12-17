// Separação entre os sistemas que usam o mesmo chip (ZatendeStok/mercados e Aline UGC Hub/hotéis):
// cada um pergunta ao outro se o número é dele antes de responder alguém que não contatou.
// A chave é derivada da chave da Evolution (a mesma nos dois sistemas).
const crypto = require("crypto");

function key() { return process.env.EVOLUTION_API_KEY || ""; }
function token(n) { return crypto.createHmac("sha256", key()).update("owns:" + String(n || "").replace(/\D/g, "")).digest("hex").slice(0, 32); }
function valid(n, t) {
  const a = Buffer.from(String(t || "")), b = Buffer.from(token(n));
  return Boolean(key()) && a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Pergunta ao outro sistema; em caso de erro responde null (não sabe).
async function otherOwns(baseUrl, n) {
  if (!baseUrl || !key()) return null;
  try {
    const d = String(n || "").replace(/\D/g, "");
    const r = await fetch(baseUrl.replace(/\/+$/, "") + "/api/webhook?owns=" + d + "&t=" + token(d), { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    return Boolean((await r.json()).owns);
  } catch { return null; }
}
module.exports = { token, valid, otherOwns };

// Passa uma conversa nova para o sistema de hotéis/UGC (ele responde a partir daqui).
async function handoff(baseUrl, msg, tipo) {
  if (!baseUrl || !key()) return false;
  try {
    const d = String(msg.number || "").replace(/\D/g, "");
    const r = await fetch(baseUrl.replace(/\/+$/, "") + "/api/webhook?claim=" + d + "&t=" + token(d), {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ tipo, msg: { id: msg.id, number: d, text: msg.text || "", kind: msg.kind || "texto", pushName: msg.pushName || "", transcribed: Boolean(msg.transcribed) } })
    });
    return r.ok;
  } catch { return false; }
}
module.exports.handoff = handoff;
