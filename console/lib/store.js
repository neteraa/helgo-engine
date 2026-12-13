// Registro das condições da permuta e do estado de cada contato.
// Usa Redis da Upstash pela API REST (integração "Upstash for Redis" da Vercel).
// Variáveis aceitas (a integração da Vercel cria as duas primeiras):
//   KV_REST_API_URL / KV_REST_API_TOKEN
//   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN
// Sem elas, o painel guarda o registro só no navegador e avisa isso na tela.

const PREFIX = "helgo:prospector:";

function config() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url, token } : null;
}

function isConfigured() {
  return config() !== null;
}

async function command(args) {
  const c = config();
  if (!c) throw new Error("Armazenamento não configurado.");
  const r = await fetch(c.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + c.token, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(10000)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error("Falha no armazenamento: " + (data.error || r.status));
  return data.result;
}

function parse(raw, fallback) {
  try {
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function getTerms() {
  return parse(await command(["GET", PREFIX + "terms"]), null);
}

async function setTerms(terms) {
  await command(["SET", PREFIX + "terms", JSON.stringify(terms)]);
}

async function getContacts() {
  const flat = (await command(["HGETALL", PREFIX + "contacts"])) || [];
  const out = {};
  for (let i = 0; i + 1 < flat.length; i += 2) out[flat[i]] = parse(flat[i + 1], null);
  return out;
}

async function getContact(key) {
  return parse(await command(["HGET", PREFIX + "contacts", key]), null);
}

async function setContact(key, record) {
  await command(["HSET", PREFIX + "contacts", key, JSON.stringify(record)]);
}

// Limite simples de tentativas de login por IP (10 a cada 15 minutos).
async function tooManyLoginAttempts(ip) {
  if (!isConfigured() || !ip) return false;
  try {
    const key = PREFIX + "login:" + ip;
    const n = await command(["INCR", key]);
    if (n === 1) await command(["EXPIRE", key, 900]);
    return n > 10;
  } catch {
    return false;
  }
}

// ---------- WhatsApp automático (Evolution API) ----------
// Chaves: wa:paused, wa:day:<AAAA-MM-DD>, wa:next (próximo envio permitido, ms),
// wa:sent (números que já receberam), wa:lock (trava contra clique duplo), wa:log.
const wa = {
  async state(day) {
    const [paused, count, next] = await Promise.all([
      command(["GET", PREFIX + "wa:paused"]),
      command(["GET", PREFIX + "wa:day:" + day]),
      command(["GET", PREFIX + "wa:next"])
    ]);
    return { paused: paused === "1", count: Number(count || 0), nextAt: Number(next || 0) };
  },
  async setPaused(on) {
    if (on) await command(["SET", PREFIX + "wa:paused", "1"]);
    else await command(["DEL", PREFIX + "wa:paused"]);
  },
  async lock(seconds) {
    return (await command(["SET", PREFIX + "wa:lock", "1", "NX", "EX", String(seconds)])) === "OK";
  },
  async unlock() {
    await command(["DEL", PREFIX + "wa:lock"]);
  },
  async alreadySent(number) {
    return Number(await command(["SISMEMBER", PREFIX + "wa:sent", number])) === 1;
  },
  async recordSent(day, number, nextAt) {
    const key = PREFIX + "wa:day:" + day;
    await command(["INCR", key]);
    await command(["EXPIRE", key, "172800"]);
    await command(["SADD", PREFIX + "wa:sent", number]);
    await command(["SET", PREFIX + "wa:next", String(nextAt)]);
  },
  async log(entry) {
    await command(["LPUSH", PREFIX + "wa:log", JSON.stringify(entry)]);
    await command(["LTRIM", PREFIX + "wa:log", "0", "199"]);
  },
  async recent(n) {
    return ((await command(["LRANGE", PREFIX + "wa:log", "0", String(n - 1)])) || []).map(x => parse(x, null)).filter(Boolean);
  }
};

module.exports = { isConfigured, getTerms, setTerms, getContacts, getContact, setContact, tooManyLoginAttempts, wa };
