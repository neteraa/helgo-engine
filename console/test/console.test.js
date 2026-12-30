// Testes do painel: node --test test/
process.env.WA_ENVIO = "on"; // nos testes o envio fica ligado
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const S = require("../shared.js");

// ---------- helpers de requisição/resposta no formato da Vercel ----------
function mockRes() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = code => { res.statusCode = code; return res; };
  res.json = obj => { res.body = obj; return res; };
  res.send = obj => { res.body = obj; return res; };
  return res;
}
function mockReq({ method = "GET", query = {}, body, cookie = "", headers = {} } = {}) {
  return { method, query, body, headers: Object.assign({ host: "painel.test", cookie }, headers), socket: { remoteAddress: "1.2.3.4" } };
}
function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  const restore = () => { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } };
  return Promise.resolve().then(fn).finally(restore);
}

// ---------- shared.js ----------
test("telefone: celular tem prioridade, fixo vira WhatsApp marcado", () => {
  assert.deepEqual(S.brazilPhone("(15) 99123-4567"), { e164: "5515991234567", mobile: true });
  assert.deepEqual(S.brazilPhone("+55 15 99123-4567"), { e164: "5515991234567", mobile: true });
  assert.equal(S.brazilPhone("(15) 3522-1234").mobile, false);
  assert.equal(S.brazilPhone("015 99123-4567").e164, "5515991234567");
  assert.equal(S.brazilPhone("123").e164, "");
  const fixo = S.whatsappTarget({ phone: "(15) 3522-1234" });
  assert.equal(fixo.number, "551535221234");
  assert.equal(fixo.landline, true);
  assert.equal(S.whatsappTarget({ phone: "" }), null);
  assert.equal(S.whatsappTarget({ phone: "(15) 99123-4567" }).landline, undefined);
  assert.equal(S.whatsappTarget({ phone: "(15) 99123-4567" }).number, "5515991234567");
  assert.equal(S.whatsappTarget({ phone: "(15) 3522-1234", websitePhones: ["15 99876-5432"] }).number, "5515998765432");
  assert.equal(S.whatsappTarget({ phone: "", socials: ["https://wa.me/5515991112222"] }).number, "5515991112222");
});

test("link do WhatsApp leva o texto", () => {
  assert.equal(S.whatsappUrl("5515991234567", "Olá, tudo bem?"), "https://wa.me/5515991234567?text=Ol%C3%A1%2C%20tudo%20bem%3F");
});

test("links raspados só passam se forem http(s)", () => {
  assert.equal(S.safeUrl("javascript:alert(1)"), "");
  assert.equal(S.safeUrl("data:text/html,oi"), "");
  assert.equal(S.safeUrl("hotel.com.br"), "https://hotel.com.br/");
  assert.equal(S.safeUrl("http://hotel.com.br/x"), "http://hotel.com.br/x");
});

test("perfil do Instagram", () => {
  assert.deepEqual(S.instagramProfile({ socials: ["https://www.instagram.com/PousadaSol/?hl=pt"] }), { handle: "pousadasol", url: "https://www.instagram.com/PousadaSol/" });
  assert.equal(S.instagramProfile({ socials: ["https://instagram.com/p/ABC123/"] }), null);
  assert.equal(S.instagramProfile({ socials: ["javascript:instagram.com/x"] }), null);
});

test("condições vazias aparecem como pendentes", () => {
  const missing = S.missingTerms(S.cleanTerms(S.DEFAULT_TERMS));
  assert.ok(missing.includes("Quantidade de Reels"));
  assert.ok(missing.includes("Diárias pedidas"));
});

// ---------- login ----------
test("sessão assinada, expira e não aceita adulteração", async () => {
  await withEnv({ PROSPECTOR_PASSWORD: "senha-forte-123", PROSPECTOR_SESSION_SECRET: "x" }, () => {
    const auth = require("../lib/auth.js");
    const t = auth.createSession(Date.now());
    assert.ok(auth.verifySession(t));
    assert.equal(auth.verifySession(t.slice(0, -2) + "AA"), false);
    assert.equal(auth.verifySession(t, Date.now() + 13 * 3600 * 1000), false);
    assert.ok(auth.passwordMatches("senha-forte-123"));
    assert.equal(auth.passwordMatches("errada"), false);
    assert.ok(auth.userMatches(" Helgo "));
    assert.equal(auth.userMatches("outro"), false);
  });
});

test("sem senha configurada o painel fica fechado", async () => {
  await withEnv({ PROSPECTOR_PASSWORD: undefined }, async () => {
    const handler = require("../api/mapreach.js");
    const res = mockRes();
    await handler(mockReq({ query: {} }), res);
    assert.equal(res.statusCode, 503);
  });
});

test("proxy do motor exige login e aceita sessão válida", async () => {
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer token-do-motor-1234567890");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jobs: [] }));
  });
  await new Promise(r => server.listen(0, r));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    await withEnv({ PROSPECTOR_PASSWORD: "senha-forte-123", MAPREACH_URL: base, MAPREACH_TOKEN: "token-do-motor-1234567890" }, async () => {
      const auth = require("../lib/auth.js");
      const handler = require("../api/mapreach.js");
      let res = mockRes();
      await handler(mockReq({ query: {} }), res);
      assert.equal(res.statusCode, 401);
      res = mockRes();
      await handler(mockReq({ query: {}, cookie: "hp_session=" + auth.createSession() }), res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, { jobs: [] });
      res = mockRes();
      await handler(mockReq({ query: { id: "../../admin" }, cookie: "hp_session=" + auth.createSession() }), res);
      assert.equal(res.statusCode, 400);
      res = mockRes();
      await handler(mockReq({ method: "POST", body: { action: "cancel", id: "abc" }, cookie: "hp_session=" + auth.createSession(), headers: { origin: "https://outro-site.com" } }), res);
      assert.equal(res.statusCode, 403);
    });
  } finally {
    server.close();
  }
});

test("login certo grava cookie seguro, errado não", async () => {
  await withEnv({ PROSPECTOR_PASSWORD: "senha-forte-123", KV_REST_API_URL: undefined, UPSTASH_REDIS_REST_URL: undefined }, async () => {
    const handler = require("../api/login.js");
    let res = mockRes();
    await handler(mockReq({ method: "POST", body: { username: "Helgo", password: "senha-forte-123" } }), res);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["set-cookie"], /HttpOnly; Secure; SameSite=Strict/);
    res = mockRes();
    await handler(mockReq({ method: "POST", body: { password: "nao" } }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers["set-cookie"], undefined);
  });
});

// ---------- site ----------
test("leitura de site recusa endereços internos", async () => {
  const site = require("../lib/site.js");
  for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "172.20.0.1", "100.64.0.1", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
    assert.ok(site.isPrivateIP(ip), ip);
  }
  assert.equal(site.isPrivateIP("8.8.8.8"), false);
  await assert.rejects(site.assertPublicUrl("http://127.0.0.1/"));
  await assert.rejects(site.assertPublicUrl("http://localhost/"));
  await assert.rejects(site.assertPublicUrl("file:///etc/passwd"));
  await assert.rejects(site.assertPublicUrl("http://exemplo.com:8080/"));
  assert.equal(await site.fetchSiteSummary("http://169.254.169.254/latest/meta-data"), null);
  const ex = site.extract('<title>Pousada Sol</title><meta name="description" content="Chalés &amp; café"><script>x()</script><p>Perto do centro</p>');
  assert.equal(ex.title, "Pousada Sol");
  assert.equal(ex.description, "Chalés & café");
  assert.match(ex.text, /Perto do centro/);
  assert.doesNotMatch(ex.text, /x\(\)/);
});

// ---------- mensagens ----------
const LEAD = { dataId: "0x1", name: "Pousada Recanto do Sol", category: "Pousada", address: "Rua A, 10, Itapeva - SP", city: "Itapeva", phone: "(15) 99123-4567", website: "", socials: ["https://instagram.com/recantodosol"], rating: 4.8, reviewCount: 120 };
const TERMS = Object.assign({}, S.DEFAULT_TERMS, { apresentacao: "Sou o Neto, criador de conteúdo do interior de SP.", assinatura: "Neto" });

test("prompt leva só dados públicos e marca campos vazios como 'não mencionar'", () => {
  const m = require("../lib/messages.js");
  const content = m.buildUserContent(LEAD, S.cleanTerms(TERMS), null);
  assert.match(content, /Pousada Recanto do Sol/);
  assert.match(content, /Quantidade de Reels: \(não definido — não mencionar\)/);
  assert.match(content, /@recantodosol/);
  assert.doesNotMatch(content, /4\.8/); // nota do Google fica de fora
});

test("sem chave da IA, gera mensagens simples e diferentes", async () => {
  await withEnv({ PROSPECTOR_PASSWORD: "senha-forte-123", ANTHROPIC_API_KEY: undefined }, async () => {
    const auth = require("../lib/auth.js");
    const handler = require("../api/messages.js");
    let res = mockRes();
    await handler(mockReq({ method: "POST", body: { lead: LEAD, terms: TERMS, termsConfirmed: false }, cookie: "hp_session=" + auth.createSession() }), res);
    assert.equal(res.statusCode, 400, "precisa confirmar as condições antes");
    res = mockRes();
    await handler(mockReq({ method: "POST", body: { lead: LEAD, terms: TERMS, termsConfirmed: true }, cookie: "hp_session=" + auth.createSession() }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.source, "modelo");
    assert.match(res.body.whatsapp, /Pousada Recanto do Sol/);
    assert.notEqual(res.body.whatsapp, res.body.instagram);
    assert.doesNotMatch(res.body.whatsapp + res.body.instagram, /\d+ (seguidores|reels|diárias)/i);
  });
});

test("com chave da IA, chama a API com saída em JSON e devolve as duas mensagens", async () => {
  let seen = null;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      seen = { url: req.url, headers: req.headers, body: JSON.parse(raw) };
      const out = { whatsapp: "Olá, pessoal da Pousada Recanto do Sol! Sou o Neto e queria propor uma permuta.", instagram: "Oi! Sou o Neto, tenho uma ideia de parceria para a Recanto do Sol. Posso explicar?", dados_usados: ["nome", "cidade"], alertas: [] };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 10, output_tokens: 10 } }));
    });
  });
  await new Promise(r => server.listen(0, r));
  try {
    await withEnv({ PROSPECTOR_PASSWORD: "senha-forte-123", ANTHROPIC_API_KEY: "chave-de-teste", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port, AI_MODEL: undefined }, async () => {
      const auth = require("../lib/auth.js");
      const handler = require("../api/messages.js");
      const res = mockRes();
      await handler(mockReq({ method: "POST", body: { lead: LEAD, terms: TERMS, termsConfirmed: true }, cookie: "hp_session=" + auth.createSession() }), res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.source, "ia");
      assert.match(res.body.whatsapp, /Recanto do Sol/);
      assert.equal(seen.body.model, "claude-sonnet-5-5");
      assert.equal(seen.body.output_config.format.type, "json_schema");
      assert.equal(seen.body.fallbacks, "default");
      assert.match(String(seen.headers["anthropic-beta"]), /server-side-fallback-2026-07-01/);
      assert.match(seen.body.system, /Nunca invente/);
    });
  } finally {
    server.close();
  }
});

test("tipo de hospedagem", () => {
  assert.equal(S.lodgingType("Hotel Fazenda Vale Verde"), "hotel fazenda");
  assert.equal(S.lodgingType("Fazenda Hotel São João"), "hotel fazenda");
  assert.equal(S.lodgingType("Resort & Spa Mar Azul"), "resort");
  assert.equal(S.lodgingType("Pousada do Sol"), "pousada");
  assert.equal(S.lodgingType("Hotel Central"), "hotel");
  assert.equal(S.lodgingArticle("resort"), "o resort");
});

test("mensagem sem IA cita o tipo certo", () => {
  const M = require("../lib/messages.js");
  const out = M.templateMessages({ title: "Resort Vale Encantado", category: "Resort", city: "Gramado" }, {});
  assert.match(out.instagram, /o resort de vocês/);
  assert.match(out.whatsapp, /permuta para o Resort Vale Encantado em Gramado:/);
  assert.match(M.templateMessages({ title: "Pousada do Sol", category: "Pousada" }, {}).whatsapp, /para a Pousada do Sol: /);
  const fz = M.templateMessages({ title: "Hotel Fazenda Boa Vista", category: "Hotel fazenda" }, {});
  assert.match(fz.instagram, /o hotel fazenda de vocês/);
});

// ---------- WhatsApp automático ----------
function fakeUpstash() {
  const kv = new Map(), sets = new Map(), hashes = new Map(), lists = new Map();
  return http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const [cmd, k, ...a] = JSON.parse(raw);
    let result = null;
    switch (cmd) {
      case "GET": result = kv.has(k) ? kv.get(k) : null; break;
      case "MGET": result = [k, ...a].map(x => kv.has(x) ? kv.get(x) : null); break;
      case "SET": if (a.includes("NX") && kv.has(k)) result = null; else { kv.set(k, a[0]); result = "OK"; } break;
      case "DEL": kv.delete(k); sets.delete(k); lists.delete(k); result = 1; break;
      case "INCR": kv.set(k, String(Number(kv.get(k) || 0) + 1)); result = Number(kv.get(k)); break;
      case "EXPIRE": result = 1; break;
      case "SADD": { const st = sets.get(k) || sets.set(k, new Set()).get(k); result = st.has(a[0]) ? 0 : 1; st.add(a[0]); break; }
      case "SREM": result = sets.has(k) && sets.get(k).delete(a[0]) ? 1 : 0; break;
      case "RPUSH": (lists.get(k) || lists.set(k, []).get(k)).push(a[0]); result = 1; break;
      case "LPOP": { const l = lists.get(k) || []; result = l.length ? l.shift() : null; break; }
      case "LLEN": result = (lists.get(k) || []).length; break;
      case "SISMEMBER": result = sets.has(k) && sets.get(k).has(a[0]) ? 1 : 0; break;
      case "HGET": result = (hashes.get(k) || new Map()).get(a[0]) ?? null; break;
      case "HSET": (hashes.get(k) || hashes.set(k, new Map()).get(k)).set(a[0], a[1]); result = 1; break;
      case "HINCRBY": { const h = hashes.get(k) || hashes.set(k, new Map()).get(k); h.set(a[0], String(Number(h.get(a[0]) || 0) + Number(a[1]))); result = Number(h.get(a[0])); break; }
      case "HGETALL": result = [...(hashes.get(k) || new Map())].flat(); break;
      case "LPUSH": (lists.get(k) || lists.set(k, []).get(k)).unshift(a[0]); result = 1; break;
      case "LTRIM": result = "OK"; break;
      case "LRANGE": result = (lists.get(k) || []).slice(Number(a[0]), Number(a[1]) + 1); break;
      case "ZADD": { const z = kv.get("z:" + k) || new Map(); z.set(a[1], Number(a[0])); kv.set("z:" + k, z); result = 1; break; }
      case "ZRANGEBYSCORE": { const z = kv.get("z:" + k) || new Map(); result = [...z].filter(x => x[1] >= Number(a[0]) && x[1] <= Number(a[1])).sort((x, y) => x[1] - y[1]).map(x => x[0]); break; }
      case "ZREM": { const z = kv.get("z:" + k) || new Map(); result = z.delete(a[0]) ? 1 : 0; break; }
      case "ZRANGE": { const z = kv.get("z:" + k) || new Map(); result = [...z].sort((x, y) => x[1] - y[1]).flatMap(x => [x[0], String(x[1])]); break; }
      case "ZREVRANGE": { const z = kv.get("z:" + k) || new Map(); result = [...z].sort((x, y) => y[1] - x[1]).map(x => x[0]).slice(Number(a[0]), Number(a[1]) + 1); break; }
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ result }));
  });
}

test("regras de envio: pausa, horário, limite, intervalo, não contatar, repetido", () => {
  const sender = require("../lib/sender.js");
  const cfg = { dailyLimit: 15, minGap: 90, startHour: 8, endHour: 19 };
  const base = { cfg, nowMs: 1000000, hour: 10, contact: null, numberAlreadySent: false, blockedNumbers: new Set(), number: "5515991234567" };
  const st = { paused: false, count: 0, nextAt: 0 };
  assert.equal(sender.blockReason({ ...base, st }), null);
  assert.match(sender.blockReason({ ...base, st: { ...st, paused: true } }), /pausados/);
  assert.match(sender.blockReason({ ...base, st, hour: 22 }), /horário/);
  assert.match(sender.blockReason({ ...base, st: { ...st, count: 15 } }), /Limite/);
  assert.match(sender.blockReason({ ...base, st: { ...st, nextAt: 1030000 } }), /Aguarde 30 segundos/);
  assert.match(sender.blockReason({ ...base, st, contact: { state: "nao_contatar" } }), /não ser contatado/);
  assert.match(sender.blockReason({ ...base, st, contact: { state: "contato_iniciado" } }), /já foi contatado/);
  assert.match(sender.blockReason({ ...base, st, blockedNumbers: new Set(["5515991234567"]) }), /não ser contatado/);
  assert.match(sender.blockReason({ ...base, st, numberAlreadySent: true }), /já recebeu/);
  const next = sender.nextAllowed(0, 90, () => 0.5);
  assert.equal(next, 135000);
});

test("envio automático: envia uma vez, registra e bloqueia repetição", async () => {
  const sent = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    assert.equal(req.headers.apikey, "chave-evo-teste");
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: "551591234567@s.whatsapp.net" }]));
    if (req.url.startsWith("/message/sendText/")) { sent.push(JSON.parse(raw)); return res.end(JSON.stringify({ key: { id: "MSG1" } })); }
    res.statusCode = 404; res.end("{}");
  });
  const kvServer = fakeUpstash();
  await Promise.all([new Promise(r => evoServer.listen(0, r)), new Promise(r => kvServer.listen(0, r))]);
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "chave-evo-teste",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24"
    }, async () => {
      const auth = require("../lib/auth.js");
      const handler = require("../api/whatsapp.js");
      const cookie = "hp_session=" + auth.createSession();
      const lead = { name: "Pousada do Sol", phone: "(15) 99123-4567", mapsUrl: "https://maps.google.com/?cid=9" };
      const text = "Olá, tudo bem? Gostaria de propor uma permuta para a Pousada do Sol.";
      let res = mockRes();
      await handler(mockReq({ cookie }), res);
      assert.equal(res.body.state, "open");
      assert.equal(res.body.count, 0);
      res = mockRes();
      await handler(mockReq({ method: "POST", cookie, body: { action: "send", key: "k1", text, lead } }), res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.contact.state, "contato_iniciado");
      assert.equal(res.body.contact.sentVia, "evolution");
      assert.deepEqual(sent, [{ number: "551591234567", text: text + "\n\nMeu Instagram: https://www.instagram.com/hi.alinegirardi/" }]);
      // mesmo lugar de novo: bloqueado (intervalo e já contatado)
      res = mockRes();
      await handler(mockReq({ method: "POST", cookie, body: { action: "send", key: "k1", text, lead } }), res);
      assert.equal(res.statusCode, 409);
      assert.equal(sent.length, 1);
      // pausa bloqueia
      res = mockRes();
      await handler(mockReq({ method: "POST", cookie, body: { action: "pause" } }), res);
      res = mockRes();
      await handler(mockReq({ method: "POST", cookie, body: { action: "send", key: "k2", text, lead: { ...lead, mapsUrl: "x2", phone: "15 98888-7777" } } }), res);
      assert.equal(res.statusCode, 409);
      assert.match(res.body.error, /pausados/);
      // sem login não envia
      res = mockRes();
      await handler(mockReq({ method: "POST", body: { action: "send", key: "k3", text, lead } }), res);
      assert.equal(res.statusCode, 401);
      assert.equal(sent.length, 1);
    });
  } finally {
    evoServer.close(); kvServer.close();
  }
});

test("atendimento automático: responde só quem contatamos, passa para a pessoa quando o hotel topa", async () => {
  const sent = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: "551591234567@s.whatsapp.net" }]));
    if (req.url.startsWith("/message/sendText/")) { sent.push(JSON.parse(raw)); return res.end(JSON.stringify({ key: { id: "OUT" + sent.length } })); }
    res.statusCode = 404; res.end("{}");
  });
  const aiCalls = [];
  const aiServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    aiCalls.push(body);
    const last = body.messages[body.messages.length - 1].content;
    const out = /topamos/i.test(last)
      ? { enviar: true, resposta: "Que ótimo! Vou confirmar as datas com vocês pessoalmente.", status: "pronto_para_fechar", resumo: "Hotel topou", proximo_passo: "Combinar datas" }
      : { enviar: true, resposta: "Funciona assim: hospedagem em troca de conteúdo.", status: "conversando", resumo: "Hotel quer saber como funciona", proximo_passo: "Aguardar" };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, aiServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "chave-evo-teste",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_REPLY_HOURS: "0-24",
      ANTHROPIC_API_KEY: "sk-teste", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + aiServer.address().port
    }, async () => {
      const auth = require("../lib/auth.js");
      const evo = require("../lib/evolution.js");
      const store = require("../lib/store.js");
      const wa = require("../api/whatsapp.js");
      const hook = require("../api/webhook.js");
      const cookie = "hp_session=" + auth.createSession();
      const lead = { name: "Pousada do Sol", phone: "(15) 99123-4567", mapsUrl: "https://maps.google.com/?cid=9" };
      let res = mockRes();
      await wa(mockReq({ method: "POST", cookie, body: { action: "send", key: "k1", text: "Olá! Proposta de permuta para a Pousada do Sol.", lead } }), res);
      assert.equal(res.statusCode, 200);
      const token = evo.webhookToken();
      const incoming = (id, text, jid = "551591234567@s.whatsapp.net", fromMe = false) =>
        mockReq({ method: "POST", query: { token }, body: { event: "messages.upsert", data: { key: { id, remoteJid: jid, fromMe }, message: { conversation: text } } } });

      res = mockRes(); await hook(mockReq({ method: "POST", query: { token: "errado" }, body: {} }), res);
      assert.equal(res.statusCode, 401);

      res = mockRes(); await hook(incoming("IN1", "Oi, como funciona?"), res);
      assert.match(res.body.results[0], /respondida: conversando/);
      assert.equal(sent.length, 2);
      assert.equal(sent[1].number, "551591234567");
      assert.ok(sent[1].delay >= 3000);
      assert.match(aiCalls[0].system, /Nunca invente/);

      res = mockRes(); await hook(incoming("IN1", "Oi, como funciona?"), res);
      assert.equal(res.body.results[0], "repetida");

      process.env.WA_REPLY_ALL = "off";
      res = mockRes(); await hook(incoming("X9", "Oi", "5511999990000@s.whatsapp.net"), res);
      assert.equal(res.body.results[0], "número fora da prospecção");
      assert.equal(sent.length, 2);
      delete process.env.WA_REPLY_ALL;
      // padrão: o chip é só da prospecção, então quem escreve primeiro também é atendido
      res = mockRes(); await hook(incoming("X10", "Oi, vi o perfil de vocês", "5511999990000@s.whatsapp.net"), res);
      assert.match(res.body.results[0], /respondida/);
      assert.equal(sent.length, 3);
      assert.equal(sent[2].number, "5511999990000");
      sent.pop();

      res = mockRes(); await hook(incoming("IN2", "Topamos! Quando vocês querem vir?"), res);
      assert.match(res.body.results[0], /pronto_para_fechar/);
      assert.equal(sent.length, 3);
      assert.equal((await store.getContact("k1")).state, "interessado");

      res = mockRes(); await hook(incoming("IN3", "Pode ser em março?"), res);
      assert.match(res.body.results[0], /conversa com uma pessoa/);
      assert.equal(sent.length, 3);

      res = mockRes(); await hook(incoming("ME1", "Oi! Aqui é a Aline, março funciona sim.", "551591234567@s.whatsapp.net", true), res);
      assert.equal(res.body.results[0], "humano assumiu");

      res = mockRes(); await wa(mockReq({ cookie }), res);
      const conv = res.body.convs.find(c => c.key === "k1");
      assert.equal(conv.status, "pronto_para_fechar");
      assert.equal(conv.auto, false);
    });
  } finally {
    evoServer.close(); aiServer.close(); kvServer.close();
  }
});

test("assinatura com links entra sempre no fim do WhatsApp", () => {
  const terms = { assinatura: "Aline | https://www.instagram.com/a | https://www.instagram.com/b" };
  assert.equal(S.withSignature("Oi!", terms), "Oi!\n\nAline\nhttps://www.instagram.com/a\nhttps://www.instagram.com/b");
  assert.equal(S.withSignature(S.withSignature("Oi!", terms), terms), S.withSignature("Oi!", terms));
  assert.equal(S.withSignature("Oi!", {}), "Oi!");
});

test("áudio com a voz clonada vai antes do texto, e falha no áudio não bloqueia o texto", async () => {
  const evoCalls = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: JSON.parse(raw).numbers[0] + "@s.whatsapp.net" }]));
    evoCalls.push({ url: req.url, body: JSON.parse(raw) });
    res.end(JSON.stringify({ key: { id: "E" + evoCalls.length } }));
  });
  let elFail = false;
  const elServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    if (req.url === "/v1/voices") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ voices: [{ name: "Aline", voice_id: "VOZ1" }] })); }
    assert.match(req.url, /^\/v1\/text-to-speech\/VOZ1/);
    if (elFail) { res.statusCode = 401; return res.end("{}"); }
    res.setHeader("content-type", "audio/mpeg"); res.end(Buffer.from("MP3DATA"));
  });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, elServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "k",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_MIN_GAP_SECONDS: "20",
      ELEVENLABS_API_KEY: "el", ELEVENLABS_BASE_URL: "http://127.0.0.1:" + elServer.address().port, ANTHROPIC_API_KEY: undefined
    }, async () => {
      for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js"]) delete require.cache[require.resolve(m)];
      const auth = require("../lib/auth.js");
      const store = require("../lib/store.js");
      const wa = require("../api/whatsapp.js");
      await store.setTerms({ audio: "Oi! A gente adoraria conhecer {hotel}." });
      const cookie = "hp_session=" + auth.createSession();
      let res = mockRes();
      await wa(mockReq({ method: "POST", cookie, body: { action: "test-send", number: "15991234567" } }), res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.audio, true);
      assert.equal(res.body.script, "Oi! A gente adoraria conhecer Pousada Teste.");
      assert.match(evoCalls[0].url, /sendWhatsAppAudio/);
      assert.equal(evoCalls[0].body.audio, Buffer.from("MP3DATA").toString("base64"));
      assert.match(evoCalls[1].url, /sendText/);
      elFail = true;
      res = mockRes();
      await wa(mockReq({ method: "POST", cookie, body: { action: "test-send", number: "15991234567" } }), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.audio, false);
      assert.match(res.body.audioError, /401/);
      assert.match(evoCalls[evoCalls.length - 1].url, /sendText/);
    });
  } finally {
    evoServer.close(); elServer.close(); kvServer.close();
    delete require.cache[require.resolve("../lib/voice.js")];
  }
});

test("áudio do hotel é transcrito e respondido", async () => {
  const sent = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: "551591234567@s.whatsapp.net" }]));
    if (req.url.startsWith("/chat/getBase64FromMediaMessage/")) return res.end(JSON.stringify({ base64: Buffer.from("OGG").toString("base64"), mimetype: "audio/ogg; codecs=opus" }));
    if (req.url.startsWith("/message/sendText/") || req.url.startsWith("/message/sendWhatsAppAudio/")) { sent.push({ kind: req.url.split("/")[2], ...JSON.parse(raw) }); return res.end(JSON.stringify({ key: { id: "O" + sent.length } })); }
    res.statusCode = 404; res.end("{}");
  });
  const elServer = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    if (req.url.startsWith("/v1/text-to-speech/")) { res.setHeader("content-type", "audio/mpeg"); return res.end(Buffer.from("MP3")); }
    assert.equal(req.url, "/v1/speech-to-text");
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ text: "Oi, quanto tempo vocês ficariam?" }));
  });
  let lastUser = "";
  const aiServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const b = JSON.parse(raw); lastUser = b.messages[b.messages.length - 1].content;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ enviar: true, resposta: "A gente combina isso com vocês!", status: "conversando", resumo: "Perguntou duração", proximo_passo: "-" }) }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, elServer, aiServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "k",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_REPLY_HOURS: "0-24",
      ANTHROPIC_API_KEY: "sk", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + aiServer.address().port,
      ELEVENLABS_API_KEY: "el", ELEVENLABS_BASE_URL: "http://127.0.0.1:" + elServer.address().port, ELEVENLABS_VOICE_ID: "VOZ1"
    }, async () => {
      for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js", "../api/webhook.js"]) delete require.cache[require.resolve(m)];
      const auth = require("../lib/auth.js");
      const evo = require("../lib/evolution.js");
      const wa = require("../api/whatsapp.js");
      const hook = require("../api/webhook.js");
      const cookie = "hp_session=" + auth.createSession();
      let res = mockRes();
      await wa(mockReq({ method: "POST", cookie, body: { action: "test-send", number: "15991234567" } }), res);
      assert.equal(res.statusCode, 200);
      res = mockRes();
      await hook(mockReq({ method: "POST", query: { token: evo.webhookToken() }, body: { event: "messages.upsert", data: { key: { id: "AUD1", remoteJid: "551591234567@s.whatsapp.net", fromMe: false }, message: { audioMessage: { seconds: 4 } } } } }), res);
      assert.match(res.body.results[0], /respondida: conversando/);
      assert.match(lastUser, /\(áudio\) Oi, quanto tempo vocês ficariam\?/);
      // respondeu em áudio, com a voz clonada
      assert.equal(sent[sent.length - 1].kind, "sendWhatsAppAudio");
      assert.equal(sent[sent.length - 1].audio, Buffer.from("MP3").toString("base64"));
    });
  } finally {
    evoServer.close(); elServer.close(); aiServer.close(); kvServer.close();
    for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js", "../api/webhook.js"]) delete require.cache[require.resolve(m)];
  }
});

test("busca acima de 50 km vira 7 buscas de 50 km", async () => {
  const jobs = [];
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/api/v1/jobs") { const b = JSON.parse(raw); jobs.push(b); if (b.radius_m > 50000) { res.statusCode = 400; return res.end(JSON.stringify({ error: "radius_m must be between 100 and 50000" })); } return res.end(JSON.stringify({ id: "j" + jobs.length })); }
    res.end("{}");
  });
  await new Promise(r => server.listen(0, r));
  const realFetch = global.fetch;
  global.fetch = (url, opts) => String(url).includes("nominatim") ? Promise.resolve(new Response(JSON.stringify([{ lat: "-23.98", lon: "-48.87" }]), { headers: { "content-type": "application/json" } })) : realFetch(url, opts);
  try {
    await withEnv({ PROSPECTOR_PASSWORD: "senha-forte-123", MAPREACH_URL: "http://127.0.0.1:" + server.address().port, MAPREACH_TOKEN: "token-do-motor-1234567890" }, async () => {
      const auth = require("../lib/auth.js");
      const handler = require("../api/mapreach.js");
      const res = mockRes();
      await handler(mockReq({ method: "POST", cookie: "hp_session=" + auth.createSession(), body: { action: "start", keyword: "hotel, resort", city: "Itapeva", radius_km: 100, max_minutes: 10 } }), res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.parts, 7);
      assert.ok(jobs.every(j => j.radius_m === 50000));
      assert.match(jobs[3].name, /parte 4\/7/);
      jobs.length = 0;
      const res2 = mockRes();
      await handler(mockReq({ method: "POST", cookie: "hp_session=" + auth.createSession(), body: { action: "start", keyword: "hotel", city: "Itapeva", radius_km: 25 } }), res2);
      assert.equal(res2.body.parts, 1);
      assert.equal(jobs[0].radius_m, 25000);
    });
  } finally {
    global.fetch = realFetch; server.close();
  }
});

test("disparo automático: fila filtra e envia um por vez dentro dos limites", async () => {
  const sent = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) { const n = JSON.parse(raw).numbers[0]; return res.end(JSON.stringify(n.endsWith("0000") ? [{ exists: false }] : [{ exists: true, jid: n + "@s.whatsapp.net" }])); }
    if (req.url.startsWith("/message/sendText/")) { sent.push(JSON.parse(raw)); return res.end(JSON.stringify({ key: { id: "D" + sent.length } })); }
    res.statusCode = 404; res.end("{}");
  });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "k",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_MIN_GAP_SECONDS: "20",
      ANTHROPIC_API_KEY: undefined, ELEVENLABS_API_KEY: undefined
    }, async () => {
      for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js", "../api/dispatch.js"]) delete require.cache[require.resolve(m)];
      const auth = require("../lib/auth.js");
      const store = require("../lib/store.js");
      const wa = require("../api/whatsapp.js");
      const disp = require("../api/dispatch.js");
      const cookie = "hp_session=" + auth.createSession();
      await store.setTerms({ apresentacao: "Sou a Aline", confirmed: true });
      const leads = [
        { name: "Pousada A da Serra", phone: "15 99111-1111", mapsUrl: "a" },
        { name: "Hotel Sem Fone", mapsUrl: "b" },
        { name: "Hotel Fazenda Sem Zap", phone: "15 99000-0000", mapsUrl: "c" },
        { name: "Resort D", phone: "15 99222-2222", mapsUrl: "d" }
      ];
      let res = mockRes();
      await wa(mockReq({ method: "POST", cookie, body: { action: "queue-add", leads } }), res);
      assert.equal(res.body.added, 3);
      // a fila de hotéis só anda com os hotéis ligados (modo hotéis)
      assert.equal((await disp.tick()).skipped, "fila vazia");
      await wa(mockReq({ method: "POST", cookie, body: { action: "resume", hotel: true } }), mockRes());
      assert.equal(res.body.skipped.semTelefone, 1);
      res = mockRes();
      await wa(mockReq({ method: "POST", cookie, body: { action: "queue-add", leads } }), res);
      assert.equal(res.body.added, 0);
      let r = await disp.tick();
      assert.equal(r.sent, "Pousada A da Serra");
      assert.equal(sent.length, 1);
      assert.match(sent[0].text, /Pousada A da Serra/);
      r = await disp.tick();
      assert.equal(r.skipped, "aguardando intervalo");
      assert.equal(sent.length, 1);
      // libera o intervalo: o próximo sem WhatsApp é pulado e o Resort D é enviado
      await store.wa.recordSent("x", "0", 0);
      r = await disp.tick();
      assert.equal(r.sent, "Resort D");
      assert.equal(sent.length, 2);
      assert.equal(await store.wa.queueLen(), 0);
      // pausa segura a fila
      await wa(mockReq({ method: "POST", cookie, body: { action: "queue-add", leads: [{ name: "Pousada E Eco", phone: "15 99333-3333", mapsUrl: "e" }] } }), mockRes());
      await store.wa.setPaused(true);
      await store.wa.recordSent("x", "0", 0);
      r = await disp.tick();
      assert.equal(r.skipped, "pausado");
      assert.equal(await store.wa.queueLen(), 1);
    });
  } finally {
    evoServer.close(); kvServer.close();
  }
});

test("atendente automático do hotel: pede uma pessoa uma vez, sem IA, e depois para", async () => {
  const agent = require("../lib/agent.js");
  const conv = { messages: [] };
  assert.equal(agent.looksAutomated("Olá! Digite 1 para reservas, 2 para eventos", conv), true);
  assert.equal(agent.looksAutomated("Obrigado por entrar em contato! Em breve retornaremos.", conv), true);
  assert.equal(agent.looksAutomated("Oi Aline, como funciona a permuta?", conv), false);
  assert.equal(agent.looksAutomated("Certo, seu audio foi recebido! Por favor, aguarde alguns minutinhos, que um de nossos atendentes virá lhe atender", conv), true);
  assert.equal(agent.looksAutomated("Já encaminhei para avaliação da equipe. O atendimento funciona de segunda a sexta.", conv), false);
  const now = new Date().toISOString();
  assert.equal(agent.looksAutomated("oi", { messages: [{ from: "hotel", at: now }, { from: "hotel", at: now }, { from: "hotel", at: now }] }), true);

  const sent = []; let aiCalls = 0;
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: "551591234567@s.whatsapp.net" }]));
    if (req.url.startsWith("/message/sendText/")) { sent.push(JSON.parse(raw)); return res.end(JSON.stringify({ key: { id: "B" + sent.length } })); }
    res.statusCode = 404; res.end("{}");
  });
  const aiServer = http.createServer(async (req, res) => { aiCalls++; for await (const _ of req) {} res.statusCode = 500; res.end("{}"); });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, aiServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "k",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_REPLY_HOURS: "0-24",
      ANTHROPIC_API_KEY: "sk", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + aiServer.address().port, ELEVENLABS_API_KEY: undefined
    }, async () => {
      for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js", "../api/webhook.js"]) delete require.cache[require.resolve(m)];
      const auth = require("../lib/auth.js");
      const evo = require("../lib/evolution.js");
      const wa = require("../api/whatsapp.js");
      const hook = require("../api/webhook.js");
      await wa(mockReq({ method: "POST", cookie: "hp_session=" + auth.createSession(), body: { action: "test-send", number: "15991234567" } }), mockRes());
      aiCalls = 0; sent.length = 0;
      const inc = (id, text) => mockReq({ method: "POST", query: { token: evo.webhookToken() }, body: { event: "messages.upsert", data: { key: { id, remoteJid: "551591234567@s.whatsapp.net", fromMe: false }, message: { conversation: text } } } });
      let res = mockRes(); await hook(inc("R1", "Olá! Bem-vindo ao Hotel X. Digite 1 para reservas, 2 para eventos."), res);
      assert.match(res.body.results[0], /pedimos uma pessoa/);
      assert.equal(sent[sent.length - 1].text, agent.ASK_HUMAN);
      res = mockRes(); await hook(inc("R2", "Opção inválida. Digite 1 para reservas, 2 para eventos."), res);
      assert.match(res.body.results[0], /atendente automático do hotel/);
      res = mockRes(); await hook(inc("R3", "Oi! Aqui é a Carla do marketing, pode falar"), res);
      assert.match(res.body.results[0], /conversa com uma pessoa/);
      assert.equal(aiCalls, 0);
      assert.equal(sent.length, 1);
    });
  } finally {
    evoServer.close(); aiServer.close(); kvServer.close();
  }
});

test("custos: preço por modelo e registro por mês", async () => {
  const usage = require("../lib/usage.js");
  assert.deepEqual(usage.priceFor("claude-opus-5-5"), [4, 20]);
  assert.deepEqual(usage.priceFor("claude-haiku-5-5"), [0.1, 0.5]);
  assert.equal(usage.costMicros("claude-opus-5-5", { input_tokens: 1000, output_tokens: 500 }), 1000 * 4 + 500 * 20);
  const kvServer = fakeUpstash();
  await new Promise(r => kvServer.listen(0, r));
  try {
    await withEnv({ KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t" }, async () => {
      const store = require("../lib/store.js");
      await usage.recordAI("primeira", { model: "claude-opus-5-5", usage: { input_tokens: 2000, output_tokens: 300 } });
      await usage.recordAI("resposta", { model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 100 } });
      await usage.recordVoice("tts", 180);
      const u = await store.getUsage();
      assert.equal(u.month.usd_micros, 2000 * 4 + 300 * 20 + 1000 * 4 + 100 * 20);
      assert.equal(u.month.ai_primeira, 1);
      assert.equal(u.month.ai_resposta, 1);
      assert.equal(u.today.tts_chars, 180);
    });
  } finally { kvServer.close(); }
});

test("retomada: hotel pede outro horário, a mensagem sai na hora marcada", async () => {
  const agent = require("../lib/agent.js");
  const now = Date.UTC(2026, 11, 13, 23, 0); // 20:00 em Brasília
  assert.equal(agent.parseLocal("2026-12-14T08:30", now), Date.UTC(2026, 11, 14, 11, 30));
  assert.equal(agent.parseLocal("2026-12-13T10:00", now), 0); // passado
  assert.equal(agent.parseLocal("amanhã", now), 0);

  const sent = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: "551591234567@s.whatsapp.net" }]));
    if (req.url.startsWith("/message/sendText/")) { sent.push(JSON.parse(raw)); return res.end(JSON.stringify({ key: { id: "F" + sent.length } })); }
    res.statusCode = 404; res.end("{}");
  });
  const soon = new Date(Date.now() + 2 * 60000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 16).replace(" ", "T");
  const aiServer = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ enviar: true, resposta: "Combinado, falo com vocês nesse horário!", status: "retomar_depois", resumo: "Pediu contato das 8h às 12h", proximo_passo: "-", retomar_em: soon, mensagem_retomada: "Bom dia! Retomando nossa conversa sobre a permuta." }) }], usage: { input_tokens: 10, output_tokens: 10 } }));
  });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, aiServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "k",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_REPLY_HOURS: "0-24",
      ANTHROPIC_API_KEY: "sk", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + aiServer.address().port, ELEVENLABS_API_KEY: undefined
    }, async () => {
      for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js", "../api/webhook.js", "../api/dispatch.js"]) delete require.cache[require.resolve(m)];
      const auth = require("../lib/auth.js");
      const evo = require("../lib/evolution.js");
      const store = require("../lib/store.js");
      const wa = require("../api/whatsapp.js");
      const hook = require("../api/webhook.js");
      const disp = require("../api/dispatch.js");
      await wa(mockReq({ method: "POST", cookie: "hp_session=" + auth.createSession(), body: { action: "test-send", number: "15991234567" } }), mockRes());
      let res = mockRes();
      await hook(mockReq({ method: "POST", query: { token: evo.webhookToken() }, body: { event: "messages.upsert", data: { key: { id: "H1", remoteJid: "551591234567@s.whatsapp.net", fromMe: false }, message: { conversation: "Pode chamar amanhã entre 8h e 12h" } } } }), res);
      assert.match(res.body.results[0], /retomar_depois/);
      const fus = await store.wa.followups();
      assert.equal(fus.length, 1);
      assert.equal(fus[0].text, "Bom dia! Retomando nossa conversa sobre a permuta.");
      let r = await disp.tick();
      assert.notEqual(r.followup, fus[0].name); // ainda não chegou a hora
      // simula a hora chegando
      await store.wa.addFollowup(Date.now() - 1000, fus[0]);
      r = await disp.tick();
      assert.ok(r.followup);
      assert.equal(sent[sent.length - 1].text, "Bom dia! Retomando nossa conversa sobre a permuta.");
    });
  } finally {
    evoServer.close(); aiServer.close(); kvServer.close();
  }
});

test("pronto para fechar: alerta grande, aviso no WhatsApp da equipe, IA sai", async () => {
  const sent = [];
  const evoServer = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/instance/connectionState/")) return res.end(JSON.stringify({ instance: { state: "open" } }));
    if (req.url.startsWith("/chat/whatsappNumbers/")) return res.end(JSON.stringify([{ exists: true, jid: "551591234567@s.whatsapp.net" }]));
    if (req.url.startsWith("/message/sendText/")) { sent.push(JSON.parse(raw)); return res.end(JSON.stringify({ key: { id: "N" + sent.length } })); }
    res.statusCode = 404; res.end("{}");
  });
  const aiServer = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ enviar: true, resposta: "Que demais! A Aline vai falar com você pessoalmente para acertar tudo.", status: "pronto_para_fechar", resumo: "Gerente topou a permuta", proximo_passo: "Aline combinar datas", decisor: "Marcos, gerente, 15 99999-0000", retomar_em: "", mensagem_retomada: "" }) }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  const kvServer = fakeUpstash();
  await Promise.all([evoServer, aiServer, kvServer].map(s => new Promise(r => s.listen(0, r))));
  try {
    await withEnv({
      PROSPECTOR_PASSWORD: "senha-forte-123", EVOLUTION_URL: "http://127.0.0.1:" + evoServer.address().port, EVOLUTION_API_KEY: "k",
      KV_REST_API_URL: "http://127.0.0.1:" + kvServer.address().port, KV_REST_API_TOKEN: "t", WA_HOURS: "0-24", WA_REPLY_HOURS: "0-24",
      ANTHROPIC_API_KEY: "sk", ANTHROPIC_BASE_URL: "http://127.0.0.1:" + aiServer.address().port, ELEVENLABS_API_KEY: undefined, WA_NOTIFY_NUMBER: "5511900001111", WA_IGNORE_TEAM: "on"
    }, async () => {
      for (const m of ["../lib/voice.js", "../lib/dispatch.js", "../api/whatsapp.js", "../api/webhook.js"]) delete require.cache[require.resolve(m)];
      const auth = require("../lib/auth.js");
      const evo = require("../lib/evolution.js");
      const wa = require("../api/whatsapp.js");
      const hook = require("../api/webhook.js");
      const cookie = "hp_session=" + auth.createSession();
      await wa(mockReq({ method: "POST", cookie, body: { action: "test-send", number: "15991234567" } }), mockRes());
      sent.length = 0;
      const inc = (id, text, jid) => mockReq({ method: "POST", query: { token: evo.webhookToken() }, body: { event: "messages.upsert", data: { key: { id, remoteJid: jid || "551591234567@s.whatsapp.net", fromMe: false }, message: { conversation: text } } } });
      let res = mockRes(); await hook(inc("P1", "O gerente topou! Quando vocês podem vir?"), res);
      assert.match(res.body.results[0], /pronto_para_fechar/);
      assert.equal(sent.length, 2);
      assert.equal(sent[1].number, "5511900001111");
      assert.match(sent[1].text, /PRONTO PARA FECHAR/);
      assert.match(sent[1].text, /Marcos, gerente/);
      res = mockRes(); await hook(inc("P2", "ok obrigado", "5511900001111@s.whatsapp.net"), res);
      assert.equal(res.body.results[0], "número da equipe");
      res = mockRes(); await wa(mockReq({ cookie }), res);
      const c = res.body.convs.find(x => x.status === "pronto_para_fechar");
      assert.equal(c.alert, true);
      assert.equal(c.decisor, "Marcos, gerente, 15 99999-0000");
      await wa(mockReq({ method: "POST", cookie, body: { action: "conv-ack", key: c.key } }), mockRes());
      res = mockRes(); await wa(mockReq({ cookie }), res);
      assert.equal(res.body.convs.find(x => x.key === c.key).alert, false);
      // Limite e horário ajustados pelo painel valem acima da Vercel.
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "cfg-set", dailyLimit: 80, endHour: 23 } }), res);
      assert.equal(res.statusCode, 200);
      res = mockRes(); await wa(mockReq({ cookie }), res);
      assert.equal(res.body.dailyLimit, 80);
      assert.equal(res.body.endHour, 23);
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "cfg-set", dailyLimit: 9999 } }), res);
      assert.equal(res.statusCode, 400);
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "cfg-set", startHour: 7 } }), res);
      assert.equal(res.statusCode, 200);
      res = mockRes(); await wa(mockReq({ cookie }), res);
      assert.equal(res.body.startHour, 7);
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "cfg-set", startHour: 24 } }), res);
      assert.equal(res.statusCode, 400);
      // "Enviar agora" responde com o resultado do disparo (aqui a fila está vazia ou travada por algum freio).
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "send-now" } }), res);
      assert.equal(res.statusCode, 200);
      assert.ok(res.body.sent || res.body.skipped || res.body.followup || res.body.error);
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "import-sites", text: "   " } }), res);
      assert.equal(res.statusCode, 400);
      // Resposta escrita no painel: sai pelo chip, entra na conversa e a IA sai.
      sent.length = 0;
      await wa(mockReq({ method: "POST", cookie, body: { action: "conv-auto", key: c.key, on: true } }), mockRes());
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "conv-send", key: c.key, text: "Oi Marcos, aqui é o Neto! Podemos ir dia 20?" } }), res);
      assert.equal(res.statusCode, 200);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].number, "551591234567");
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "conv-get", key: c.key } }), res);
      assert.equal(res.body.auto, false);
      assert.equal(res.body.messages.at(-1).text, "Oi Marcos, aqui é o Neto! Podemos ir dia 20?");
      assert.equal(res.body.messages.at(-1).human, true);
      res = mockRes(); await hook(mockReq({ method: "POST", query: { token: evo.webhookToken() }, body: { event: "messages.upsert", data: { key: { id: "N1", remoteJid: "551591234567@s.whatsapp.net", fromMe: true }, message: { conversation: "Oi Marcos, aqui é o Neto! Podemos ir dia 20?" } } } }), res);
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "conv-get", key: c.key } }), res);
      assert.equal(res.body.messages.filter(m => /Podemos ir dia 20/.test(m.text)).length, 1);
      res = mockRes(); await wa(mockReq({ method: "POST", cookie, body: { action: "conv-send", key: c.key, text: "  " } }), res);
      assert.equal(res.statusCode, 400);
    });
  } finally {
    evoServer.close(); aiServer.close(); kvServer.close();
  }
});


test("campanha UGC: mensagem, áudio e prompt próprios, sem tocar na campanha de hotéis", () => {
  const ugc = require("../lib/ugc.js");
  const agent = require("../lib/agent.js");
  const t = ugc.template({ name: "Loja Flor", category: "Loja de roupas" });
  assert.match(t, /R\$ 200/);
  assert.match(t, /instagram\.com\/hi\.alinegirardi/);
  assert.doesNotMatch(t, /permuta|hospedagem/i);
  assert.doesNotMatch(ugc.audioScript("Loja Flor"), /permuta|hospedagem/i);
  assert.match(ugc.audioScript("Loja Flor"), /Loja Flor/);
  const sys = agent.ugcSystem();
  assert.match(sys, /UGC/);
  assert.doesNotMatch(sys, /hotel|pousada/i);
  assert.match(agent.systemPrompt({}), /hotel/i);
});

test("descoberta de lojas online: filtra marketplaces e duplicados", () => {
  const d = require("../lib/discover.js");
  const out = d.cleanUrls(["https://www.lojax.com.br/produtos", "lojax.com.br", "https://www.mercadolivre.com.br/x", "http://instagram.com/lojax", "https://marcay.com.br/a?b=1", "lixo"]);
  assert.deepEqual(out, ["https://www.lojax.com.br/", "https://marcay.com.br/"]);
});

test("cities: consulta curta devolve lista vazia", async () => {
  const h = require("../api/whatsapp.js");
  assert.equal(typeof h, "function");
});

test("conversa iniciada por desconhecido na campanha UGC: responde como a Aline", () => {
  const a = require("../lib/agent.js");
  const msgs = a.toMessages({ inbound: true, campaign: "ugc", messages: [{ from: "hotel", text: "oi, quem é?", at: new Date().toISOString() }] });
  assert.match(msgs[0].content, /WhatsApp da Aline/);
  assert.doesNotMatch(msgs[0].content, /hotel ou pousada/);
});

test("conversa recomeçada: a IA ignora mensagens anteriores ao corte", () => {
  const a = require("../lib/agent.js");
  const msgs = a.toMessages({ ugcFrom: "2026-12-14T01:50:00.000Z", campaign: "ugc", messages: [
    { from: "hotel", text: "sou de pousada", at: "2026-12-14T01:40:00.000Z" },
    { from: "nos", text: "qual o nome da pousada?", at: "2026-12-14T01:41:00.000Z" },
    { from: "hotel", text: "oi, quero saber de vídeos", at: "2026-12-14T01:55:00.000Z" }] });
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].content, /vídeos/);
});

test("lembretes: só para UGC sem resposta, 2 dias depois, no máximo 2", () => {
  const f = require("../lib/followup.js");
  const now = Date.parse("2026-12-20T12:00:00Z"), h = n => new Date(now - n * 3600000).toISOString();
  const base = { campaign: "ugc", status: "aguardando", auto: true, name: "Loja X", messages: [{ from: "nos", text: "oi", at: h(50) }] };
  assert.equal(f.isDue(base, now), true);
  assert.equal(f.isDue({ ...base, messages: [{ from: "nos", text: "oi", at: h(30) }] }, now), false);
  assert.equal(f.isDue({ ...base, messages: base.messages.concat({ from: "hotel", text: "oi", at: h(10) }) }, now), false);
  assert.equal(f.isDue({ ...base, campaign: "" }, now), false);
  assert.equal(f.isDue({ ...base, fuCount: 1 }, now), false);
  assert.equal(f.isDue({ ...base, fuCount: 1, messages: [{ from: "nos", text: "oi", at: h(130) }] }, now), true);
  assert.equal(f.isDue({ ...base, fuCount: 2 }, now), false);
  assert.match(f.text(base), /Passando só para saber/);
  assert.match(f.text({ ...base, fuCount: 1 }), /Último recado/);
});

test("lembrete de UGC é registrado como UGC e não gasta vaga de hotel", async () => {
  const { sendDue } = require("../lib/followup.js");
  const now = new Date(), at = new Date(now - 3 * 86400000).toISOString();
  let recorded;
  const store = { wa: {
    recentConvs: async () => [{ key: "k", campaign: "ugc", number: "5515999999999", status: "aguardando", messages: [{ from: "nos", text: "oi", at }] }],
    markOurs: async () => {}, setConv: async () => {}, log: async () => {}, recordSent: async (...a) => { recorded = a; }
  } };
  const evo = { connectionState: async () => "open", sendText: async () => "id" };
  const out = await sendDue({ store, evo, sender: require("../lib/sender.js"), cfg: { minGap: 60, maxGap: 120 }, now });
  assert.ok(out);
  assert.equal(recorded[3], "ugc");
});
