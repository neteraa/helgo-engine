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
  async lockConv(key, seconds) {
    return (await command(["SET", PREFIX + "wa:convlock:" + key, "1", "NX", "EX", String(seconds)])) === "OK";
  },
  async unlockConv(key) {
    await command(["DEL", PREFIX + "wa:convlock:" + key]);
  },
  async alreadySent(number) {
    return Number(await command(["SISMEMBER", PREFIX + "wa:sent", number])) === 1;
  },
  // Contador separado dos hotéis: no máximo HOTEL_DAILY_LIMIT (padrão 15) por dia, à parte do UGC.
  async hotelCount(day) {
    return Number((await command(["GET", PREFIX + "wa:hotelday:" + day])) || 0);
  },
  async recordSent(day, number, nextAt, campaign) {
    const key = PREFIX + "wa:day:" + day;
    await command(["INCR", key]);
    await command(["EXPIRE", key, "172800"]);
    if (campaign !== "ugc") {
      const hk = PREFIX + "wa:hotelday:" + day;
      await command(["INCR", hk]);
      await command(["EXPIRE", hk, "172800"]);
    }
    await command(["SADD", PREFIX + "wa:sent", number]);
    await command(["SET", PREFIX + "wa:next", String(nextAt)]);
  },
  async log(entry) {
    await command(["LPUSH", PREFIX + "wa:log", JSON.stringify(entry)]);
    await command(["LTRIM", PREFIX + "wa:log", "0", "199"]);
  },
  // número (como aparece no WhatsApp) -> chave do lugar
  async mapNumber(number, key) {
    await command(["SET", PREFIX + "wa:num:" + number, key]);
  },
  async keyForNumber(number) {
    return command(["GET", PREFIX + "wa:num:" + number]);
  },
  // evita processar a mesma mensagem duas vezes
  async firstTime(id) {
    return (await command(["SET", PREFIX + "wa:msg:" + id, "1", "NX", "EX", "172800"])) === "OK";
  },
  async markOurs(id) {
    if (id) await command(["SET", PREFIX + "wa:ours:" + id, "1", "EX", "172800"]);
  },
  async isOurs(id) {
    return Boolean(id) && (await command(["GET", PREFIX + "wa:ours:" + id])) === "1";
  },
  async cfgOverrides() {
    return parse(await command(["GET", PREFIX + "wa:cfg"]), {}) || {};
  },
  async setCfgOverrides(o) {
    await command(["SET", PREFIX + "wa:cfg", JSON.stringify(o)]);
  },
  async autoEnabled() {
    return (await command(["GET", PREFIX + "wa:auto"])) !== "0";
  },
  async setAuto(on) {
    await command(["SET", PREFIX + "wa:auto", on ? "1" : "0"]);
  },
  async getConv(key) {
    return parse(await command(["GET", PREFIX + "wa:conv:" + key]), null);
  },
  async setConv(key, conv) {
    await command(["SET", PREFIX + "wa:conv:" + key, JSON.stringify(conv)]);
    await command(["ZADD", PREFIX + "wa:convs", String(Date.now()), key]);
  },
  async recentConvs(n) {
    const keys = (await command(["ZREVRANGE", PREFIX + "wa:convs", "0", String(n - 1)])) || [];
    if (!keys.length) return [];
    const vals = (await command(["MGET", ...keys.map(k => PREFIX + "wa:conv:" + k)])) || [];
    const out = [];
    keys.forEach((k, i) => { const c = parse(vals[i], null); if (c) out.push({ key: k, ...c }); });
    return out;
  },
  // Estado da reposição automática de hotéis
  async refillState() { return parse(await command(["GET", PREFIX + "wa:refill"]), {}); },
  async setRefillState(o) { await command(["SET", PREFIX + "wa:refill", JSON.stringify(o || {})]); },
  // Fila do disparo automático
  async queueAdd(items, front) {
    let added = 0;
    // front: entram na frente da fila (campanha UGC), mantendo a ordem entre si.
    for (const it of front ? items.slice().reverse() : items) {
      if (Number(await command(["SADD", PREFIX + "wa:queued", it.key])) === 1) {
        await command([front ? "LPUSH" : "RPUSH", PREFIX + "wa:queue", JSON.stringify(it)]);
        added++;
      }
    }
    return added;
  },
  async queuePop() {
    const raw = await command(["LPOP", PREFIX + "wa:queue"]);
    const it = parse(raw, null);
    if (it) await command(["SREM", PREFIX + "wa:queued", it.key]);
    return it;
  },
  async queuePushFront(it) {
    await command(["LPUSH", PREFIX + "wa:queue", JSON.stringify(it)]);
    await command(["SADD", PREFIX + "wa:queued", it.key]);
  },
  async queueLen() {
    return Number(await command(["LLEN", PREFIX + "wa:queue"])) || 0;
  },
  async queuePeek(n) {
    return ((await command(["LRANGE", PREFIX + "wa:queue", "0", String(n - 1)])) || []).map(x => parse(x, null)).filter(Boolean);
  },
  async queueClear() {
    await command(["DEL", PREFIX + "wa:queue"]);
    await command(["DEL", PREFIX + "wa:queued"]);
  },
  // Retomadas agendadas (hotel pediu para falar em outro horário)
  async addFollowup(ts, item) {
    await command(["ZADD", PREFIX + "wa:follow", String(ts), JSON.stringify(item)]);
  },
  async dueFollowup(nowMs) {
    const list = (await command(["ZRANGEBYSCORE", PREFIX + "wa:follow", "0", String(nowMs), "LIMIT", "0", "1"])) || [];
    if (!list.length) return null;
    const removed = Number(await command(["ZREM", PREFIX + "wa:follow", list[0]]));
    return removed ? parse(list[0], null) : null;
  },
  async followups() {
    const flat = (await command(["ZRANGE", PREFIX + "wa:follow", "0", "49", "WITHSCORES"])) || [];
    const out = [];
    for (let i = 0; i + 1 < flat.length; i += 2) { const it = parse(flat[i], null); if (it) out.push({ ...it, at: Number(flat[i + 1]) }); }
    return out;
  },
  async recent(n) {
    return ((await command(["LRANGE", PREFIX + "wa:log", "0", String(n - 1)])) || []).map(x => parse(x, null)).filter(Boolean);
  }
};

// ---------- custos (IA e voz) ----------
// Guardado por mês e por dia (fuso de Brasília). Dólares em micro-dólares inteiros.
function monthDay(now = new Date()) {
  const d = now.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  return { month: d.slice(0, 7), day: d };
}

async function addUsage(fields) {
  if (!isConfigured()) return;
  try {
    const { month, day } = monthDay();
    for (const key of [PREFIX + "usage:" + month, PREFIX + "usage:" + day]) {
      for (const [f, v] of Object.entries(fields)) if (v) await command(["HINCRBY", key, f, String(Math.round(v))]);
      await command(["EXPIRE", key, String(400 * 86400)]);
    }
  } catch {}
}

async function getUsage() {
  const { month, day } = monthDay();
  const read = async k => {
    const flat = (await command(["HGETALL", PREFIX + "usage:" + k])) || [];
    const o = {};
    for (let i = 0; i + 1 < flat.length; i += 2) o[flat[i]] = Number(flat[i + 1]) || 0;
    return o;
  };
  return { month: await read(month), today: await read(day), monthKey: month };
}

module.exports = { addUsage, getUsage, isConfigured, getTerms, setTerms, getContacts, getContact, setContact, tooManyLoginAttempts, wa };
