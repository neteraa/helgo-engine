// Envio automático pelo chip conectado na Evolution API.
// GET                         -> estado da conexão, contagem do dia, limites e últimos envios
// POST { action: "connect" }  -> QR code / código de pareamento
// POST { action: "pause" | "resume" | "logout" }
// POST { action: "send", key, text, lead }  -> envia a mensagem revisada de um lugar
const auth = require("../lib/auth.js");
const store = require("../lib/store.js");
const evo = require("../lib/evolution.js");
const sender = require("../lib/sender.js");
const shared = require("../shared.js");
const { readJsonBody } = require("../lib/http.js");
const voice = require("../lib/voice.js");
const dispatch = require("../lib/dispatch.js");
const { maybeAudio } = dispatch;


// Explica em uma frase quando sai o próximo envio da fila.
function nextInfo(st, cfg, queue, state) {
  const now = new Date();
  const h = sender.hourNow(now);
  if (!queue) return { text: "fila vazia", ok: false };
  if (state !== "open") return { text: "chip desconectado", ok: false };
  if (st.paused) return { text: "envios pausados", ok: false };
  if (st.count >= cfg.dailyLimit) return { text: "limite de hoje atingido, volta amanhã às " + cfg.startHour + "h", ok: false };
  if (h < cfg.startHour) return { text: "começa hoje às " + cfg.startHour + "h", ok: true };
  if (h >= cfg.endHour) return { text: "volta amanhã às " + cfg.startHour + "h", ok: true };
  if (st.nextAt > now.getTime()) return { text: "próximo envio às " + new Date(st.nextAt).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }) + " (pode atrasar até 5 min)", ok: true };
  return { text: "próximo envio nos próximos minutos", ok: true };
}


const norm = x => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
let CITIES = null;
async function loadCities() {
  if (CITIES) return CITIES;
  const r = await fetch("https://servicodados.ibge.gov.br/api/v1/localidades/municipios?orderBy=nome", { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("ibge");
  const list = await r.json();
  CITIES = list.map(m => { const uf = (((m.microrregiao || {}).mesorregiao || {}).UF || (m["regiao-imediata"] || {})["regiao-intermediaria"]?.UF || {}).sigla || ""; return { n: norm(m.nome), label: m.nome + (uf ? ", " + uf : "") + ", Brasil" }; });
  return CITIES;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!auth.requireAuth(req, res)) return;
  const cfg = sender.settings(store.isConfigured() ? await store.wa.cfgOverrides() : null);
  if (!evo.config()) return res.status(200).json({ configured: false, reason: "Defina EVOLUTION_URL e EVOLUTION_API_KEY na Vercel." });
  if (!store.isConfigured()) return res.status(200).json({ configured: false, reason: "O envio automático precisa do armazenamento (Upstash) ligado." });

  try {
    if (req.method === "GET") {
      const [state, st, recent, auto, convs, queue, queueNext] = await Promise.all([evo.connectionState(), store.wa.state(sender.today()), store.wa.recent(40), store.wa.autoEnabled(), store.wa.recentConvs(150), store.wa.queueLen(), store.wa.queuePeek(500)]);
      let usageData = null;
      try { usageData = await store.getUsage(); } catch {}
      let webhook = false;
      if (state === "open") { try { const w = await evo.getWebhook(); webhook = Boolean(w && w.enabled && String(w.url || "").includes("/api/webhook")); } catch {} }
      return res.status(200).json({ configured: true, state, ...st, ...cfg, recent, auto, webhook, teamTestUntil: Number((await store.wa.cfgOverrides()).teamTestUntil || 0), usage: usageData, budgetUsd: Number(process.env.AI_BUDGET_USD || 30), queue, queueNext: queueNext.slice(0, 100).map(q => (q.lead && (q.lead.name || q.lead.title)) || ""), queueCamp: queueNext.slice(0, 100).map(q => q.campaign || ""), queueUgc: queueNext.filter(q => q.campaign === "ugc").length, queueBatches: Object.values(queueNext.reduce((m, q) => { if (q.batch) { const b = m[q.batch.id] || (m[q.batch.id] = { id: q.batch.id, name: q.batch.name, n: 0 }); b.n++; } return m; }, {})), queuedKeys: queueNext.map(q => q.key), nextInfo: nextInfo(st, cfg, queue, state), aiReplies: Boolean(process.env.ANTHROPIC_API_KEY), voice: voice.configured(), convs: convs.map(c => ({ key: c.key, number: c.number, name: c.name, alert: Boolean(c.alert), decisor: c.decisor || "", temperatura: c.temperatura || "", indicacoes: c.indicacoes || [], place: c.place || null, campaign: c.campaign || "", batch: c.batch || null, status: c.status, auto: c.auto, resumo: c.resumo, proximo: c.proximo, updatedAt: c.updatedAt, firstAt: ((c.messages || []).find(m => m.from === "nos") || (c.messages || [])[0] || {}).at || c.updatedAt, last: (c.messages || []).slice(-4) })) });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
    if (!auth.sameOrigin(req)) return res.status(403).json({ error: "Origem não permitida." });
    const body = readJsonBody(req) || {};

    if (body.action === "connect") return res.status(200).json(await evo.connect());
    if (body.action === "pause" || body.action === "resume") {
      await store.wa.setPaused(body.action === "pause");
      // Só o modo hotéis liga/desliga a fila de hotéis; o UGC retoma sem soltar essa fila.
      if (body.hotel === true) await store.wa.setCfgOverrides({ ...(await store.wa.cfgOverrides()), hotelOn: body.action === "resume" });
      return res.status(200).json({ paused: body.action === "pause" });
    }
    if (body.action === "logout") { await evo.logout(); return res.status(200).json({ ok: true }); }
    if (body.action === "auto-on" || body.action === "auto-off") {
      const on = body.action === "auto-on";
      if (on) {
        const host = req.headers["x-forwarded-host"] || req.headers.host;
        await evo.setWebhook("https://" + host + "/api/webhook?token=" + evo.webhookToken());
      }
      await store.wa.setAuto(on);
      return res.status(200).json({ auto: on });
    }
    // Teste completo com um número seu: manda a mensagem de primeiro contato
    // (sem contar no limite nem no horário) e deixa a IA responder o que você mandar.
    if (body.action === "test-send") {
      const bp = shared.brazilPhone(body.number);
      if (!bp.e164) return res.status(400).json({ error: "Número inválido. Use DDD + número." });
      if ((await evo.connectionState()) !== "open") return res.status(409).json({ error: "O chip não está conectado." });
      const jid = await evo.whatsappNumber(bp.e164);
      if (!jid) return res.status(422).json({ error: "Esse número não tem WhatsApp." });
      const messages = require("../lib/messages.js");
      const terms = shared.cleanTerms((await store.getTerms()) || {});
      const ugc = body.campaign === "ugc";
      const lead = ugc ? { name: "Loja Teste", category: "Loja de decoração", city: "Itapeva" } : { name: "Pousada Teste", category: "Pousada", city: "Itapeva" };
      let text;
      if (ugc) text = await require("../lib/ugc.js").messageFor(lead, null, messages);
      else {
        try { text = messages.aiConfigured() ? (await messages.generateWithClaude(lead, terms, null)).whatsapp : messages.templateMessages(lead, terms).whatsapp; }
        catch { text = messages.templateMessages(lead, terms).whatsapp; }
      }
      text = (ugc ? "[TESTE UGC] Responda como se fosse a dona da loja para ver o atendimento da Aline.\n\n" : "[TESTE] Responda como se fosse a pousada para ver o atendimento automático.\n\n") + text;
      const audioOut = await maybeAudio(jid, lead.name, ugc ? "ugc" : undefined);
      const id = await evo.sendText(jid, text, audioOut.audio ? 4000 : 0);
      const key = "teste:" + jid;
      const at = new Date().toISOString();
      await store.wa.markOurs(id);
      await store.wa.mapNumber(jid, key);
      if (jid !== bp.e164) await store.wa.mapNumber(bp.e164, key);
      await store.wa.setConv(key, { name: "Teste (" + jid + ")", number: jid, ...(ugc ? { campaign: "ugc" } : {}), auto: true, replies: 0, status: "aguardando", resumo: "", proximo: "", updatedAt: at, messages: [{ from: "nos", text, at }] });
      await store.wa.log({ at, key, name: "Teste", number: jid, result: "teste" });
      return res.status(200).json({ ok: true, text, audio: audioOut.audio, audioError: audioOut.audioError, script: audioOut.script });
    }
    if (body.action === "queue-add") {
      const leads = Array.isArray(body.leads) ? body.leads.slice(0, 500) : [];
      const contacts = await store.getContacts();
      const skipped = { semTelefone: 0, jaContatado: 0, jaEnviado: 0, simples: 0 };
      const items = [];
      for (const lead of leads) {
        if (!lead || typeof lead !== "object" || !shared.leadName(lead)) continue;
        const key = shared.leadKey(lead);
        const target = shared.whatsappTarget(lead);
        if (!target) { skipped.semTelefone++; continue; }
        if (body.campaign !== "ugc" && !shared.hotelTop(lead)) { skipped.simples++; continue; }
        const c = contacts[key];
        if (c && shared.CONTACTED_STATES.includes(c.state)) { skipped.jaContatado++; continue; }
        if (await store.wa.alreadySent(target.number)) { skipped.jaEnviado++; continue; }
        items.push({ key, lead: { name: lead.name, title: lead.title, category: lead.category, categories: lead.categories, address: lead.address, city: lead.city, state: lead.state, description: lead.description, website: lead.website, phone: lead.phone, websitePhones: lead.websitePhones, socials: lead.socials, mapsUrl: lead.mapsUrl, dataId: lead.dataId, placeId: lead.placeId, rating: lead.rating != null ? lead.rating : lead.review_rating, reviews: lead.reviews != null ? lead.reviews : lead.review_count, priceRange: lead.priceRange || lead.price_range, latitude: lead.latitude, longitude: lead.longitude != null ? lead.longitude : lead.longtitude }, addedAt: new Date().toISOString(), ...(body.campaign === "ugc" ? { campaign: "ugc", batch: body.batch && body.batch.id ? { id: String(body.batch.id).slice(0, 40), name: String(body.batch.name || "").slice(0, 120) } : undefined } : {}) });
      }
      const added = await store.wa.queueAdd(items, body.campaign === "ugc");
      return res.status(200).json({ added, already: items.length - added, skipped, queue: await store.wa.queueLen() });
    }
    // Lista de sites colada pela Aline (lojas online): lê o contato público de cada site.
    if (body.action === "cities") {
      const q = norm(body.q).trim();
      if (q.length < 2) return res.status(200).json({ cities: [] });
      try {
        const all = await loadCities();
        const starts = [], has = [];
        for (const c of all) { const n = c.n; if (n.startsWith(q)) starts.push(c.label); else if (n.includes(q)) has.push(c.label); if (starts.length >= 8) break; }
        return res.status(200).json({ cities: starts.concat(has).slice(0, 8) });
      } catch { return res.status(200).json({ cities: [] }); }
    }
    // Modo teste: por 60 minutos o app responde também o número da equipe (para testar do próprio celular).
    if (body.action === "team-test") {
      const num = String(process.env.WA_NOTIFY_NUMBER || "").replace(/\D/g, "");
      if (!num) return res.status(400).json({ error: "Não há número da equipe configurado." });
      const prev = await store.wa.cfgOverrides();
      if (body.on === false) { await store.wa.setCfgOverrides({ ...prev, teamTestUntil: 0 }); return res.status(200).json({ on: false }); }
      const until = Date.now() + 60 * 60000, key = "teste:team:" + num + ":" + Date.now();
      await store.wa.mapNumber(num, key);
      await store.wa.setConv(key, { name: "Teste (meu número)", number: num, auto: true, replies: 0, status: "conversando", inbound: true, campaign: "ugc", resumo: "", proximo: "", updatedAt: new Date().toISOString(), messages: [] });
      await store.wa.setCfgOverrides({ ...prev, teamTestUntil: until });
      return res.status(200).json({ on: true, until });
    }
    if (body.action === "ugc-check") {
      // Cruzamento: quais números já receberam proposta, estão na fila ou já têm conversa.
      const nums = [...new Set((Array.isArray(body.numbers) ? body.numbers : []).map(x => String(x).replace(/\D/g, "")).filter(x => x.length >= 10 && x.length <= 15))].slice(0, 200);
      const out = {};
      await Promise.all(nums.map(async n => {
        if (await store.wa.alreadySent(n)) out[n] = "já recebeu proposta";
        else if (await store.wa.keyForNumber(n)) out[n] = "já tem conversa";
      }));
      return res.status(200).json({ known: out });
    }
    if (body.action === "discover-ugc-brands") {
      const d = require("../lib/discover.js");
      if (!require("../lib/messages.js").aiConfigured()) return res.status(400).json({ error: "A IA não está configurada." });
      try {
        const items = await d.discoverUgcBrands(body.segment, body.count, Array.isArray(body.exclude) ? body.exclude.map(String) : []);
        return res.status(200).json({ items });
      } catch (e) { return res.status(502).json({ error: "Não consegui procurar marcas que usam UGC agora. Tente de novo em instantes." }); }
    }
    if (body.action === "discover-instagram") {
      const d = require("../lib/discover.js");
      if (!require("../lib/messages.js").aiConfigured()) return res.status(400).json({ error: "A IA não está configurada." });
      try {
        const items = await d.discoverInstagram(body.segment, body.count, Array.isArray(body.exclude) ? body.exclude.map(String) : [], body.debug === true, body.intl === true, body.round);
        return res.status(200).json({ items });
      } catch (e) { return res.status(502).json({ error: "Não consegui procurar no Instagram agora. Tente de novo em instantes." }); }
    }
    if (body.action === "ugc-compare") {
      const ugc = require("../lib/ugc.js");
      const lead = { name: String(body.name || "Casa Aurora Decor").slice(0, 80), category: String(body.category || "Loja de decoração").slice(0, 60), city: "São Paulo" };
      try { return res.status(200).json({ r: await ugc.compareFirst(lead, String(body.model || "").slice(0, 40), body.effort === "low" ? "low" : "medium") }); }
      catch (e) { return res.status(502).json({ error: String(e.message || e).slice(0, 160) }); }
    }
    if (body.action === "ugc-preview" || body.action === "ugc-send-one") {
      const lead = body.lead && typeof body.lead === "object" ? body.lead : null;
      if (!lead || !shared.leadName(lead)) return res.status(400).json({ error: "Empresa não informada." });
      const key = shared.leadKey(lead);
      if (body.action === "ugc-preview") {
        const target = shared.whatsappTarget(lead);
        if (!target) return res.status(400).json({ error: "Esta empresa não tem WhatsApp." });
        if (await store.wa.alreadySent(target.number)) return res.status(409).json({ error: "Esta empresa já recebeu uma proposta." });
        const web = shared.safeUrl(lead.website);
        let site = null;
        if (web && !/instagram\.com|facebook\.com|wa\.me|whatsapp\.com/i.test(web)) { try { site = await require("../lib/site.js").fetchSiteSummary(web); } catch {} }
        const text = await require("../lib/ugc.js").messageFor(lead, site, require("../lib/messages.js"));
        return res.status(200).json({ text, audio: require("../lib/voice.js").configured() });
      }
      const text = String(body.text || "").trim();
      if (text.length < 20 || text.length > 2000) return res.status(400).json({ error: "Mensagem vazia ou longa demais." });
      const out = await dispatch.sendToLead({ key, lead, text, cfg, campaign: "ugc", manual: true, batch: body.batch && body.batch.id ? { id: String(body.batch.id).slice(0, 40), name: String(body.batch.name || "").slice(0, 120) } : undefined });
      return res.status(out.status).json(out.body);
    }
    if (body.action === "ugc-signals") {
      // Lê o site de cada empresa (até 8 por chamada) e diz se ela já trabalha com criadores/UGC.
      const site = require("../lib/site.js");
      const urls = (Array.isArray(body.urls) ? body.urls : []).map(String).slice(0, 8);
      const out = {};
      await Promise.all(urls.map(async u => { try { const page = await site.fetchSiteHtml(u); const sg = page ? site.ugcSignal(page.html) : ""; if (sg) out[u] = sg; } catch {} }));
      return res.status(200).json({ signals: out });
    }
    if (body.action === "discover-online") {
      const d = require("../lib/discover.js");
      if (!require("../lib/messages.js").aiConfigured()) return res.status(400).json({ error: "A IA não está configurada." });
      try {
        const urls = await d.discoverOnline(body.segment, body.count, Array.isArray(body.exclude) ? body.exclude.map(String) : []);
        return res.status(200).json({ urls });
      } catch (e) { return res.status(502).json({ error: "Não consegui procurar lojas online agora. Tente de novo em instantes." }); }
    }
    if (body.action === "ugc-classify") {
      const d = require("../lib/discover.js");
      if (!require("../lib/messages.js").aiConfigured()) return res.status(200).json({ items: [] });
      try {
        const leads = (Array.isArray(body.leads) ? body.leads : []).slice(0, 120);
        return res.status(200).json({ items: await d.classify(body.segment, leads) });
      } catch { return res.status(200).json({ items: [] }); }
    }
    if (body.action === "import-sites") {
      const site = require("../lib/site.js");
      const urls = [...new Set(String(body.text || "").split(/[\s,;]+/).map(x => x.trim()).filter(Boolean).map(x => /^https?:\/\//i.test(x) ? x : "https://" + x.replace(/^www\./i, "www.")).filter(x => /^https?:\/\/[^\s/]+\.[a-z]{2,}/i.test(x)))].slice(0, 30);
      if (!urls.length) return res.status(400).json({ error: "Cole um ou mais endereços de site, um por linha." });
      const leads = [], noContact = [];
      for (let i = 0; i < urls.length; i += 5) {
        await Promise.all(urls.slice(i, i + 5).map(async u => {
          const page = await site.fetchSiteHtml(u);
          if (!page) { noContact.push(u); return; }
          const c = site.contactsFromHtml(page.html);
          const nums = c.whatsapp.concat(c.phones);
          const host = new URL(page.url).hostname.replace(/^www\./, "");
          const lead = { name: c.name || host, ugcSignal: site.ugcSignal(page.html), category: "Loja online", website: page.url, phone: nums[0] || "", websitePhones: nums.slice(1), description: c.description, socials: c.instagram.map(h => "https://www.instagram.com/" + h + "/"), city: "", state: "", address: host };
          if (!shared.whatsappTarget(lead)) { noContact.push(u); return; }
          leads.push(lead);
        }));
      }
      return res.status(200).json({ leads, noContact });
    }
    if (body.action === "queue-clear") {
      await store.wa.queueClear();
      return res.status(200).json({ queue: 0 });
    }
    if (body.action === "conv-reply") {
      const key = String(body.key || "").slice(0, 300);
      const conv = key && await store.wa.getConv(key);
      if (!conv) return res.status(404).json({ error: "Conversa não encontrada." });
      if (!(await store.wa.lockConv(key, 55))) return res.status(429).json({ error: "Essa conversa já está sendo respondida." });
      try {
        conv.auto = true; conv.alert = false;
        if (conv.inbound && !conv.campaign && process.env.WA_INBOUND_CAMPAIGN !== "hotel") conv.campaign = "ugc";
        const result = await require("./webhook.js").replyWithAI(key, conv, { number: conv.number, transcribed: false });
        return res.status(200).json({ ok: true, result });
      } finally { await store.wa.unlockConv(key); }
    }
    // Limite por dia e horário de envio, ajustáveis pelo painel (valem acima da Vercel).
    if (body.action === "cfg-set") {
      const prev = await store.wa.cfgOverrides();
      const next = { ...prev };
      const lim = Number(body.dailyLimit), end = Number(body.endHour), start = Number(body.startHour);
      if (body.startHour != null && body.startHour !== "") {
        if (!Number.isInteger(start) || start < 0 || start > 23) return res.status(400).json({ error: "O horário inicial deve ser de 0 a 23." });
        next.startHour = start;
      }
      if (body.dailyLimit != null && body.dailyLimit !== "") {
        if (!Number.isInteger(lim) || lim < 1 || lim > 200) return res.status(400).json({ error: "O limite por dia deve ser um número de 1 a 200." });
        next.dailyLimit = lim;
      }
      if (body.endHour != null && body.endHour !== "") {
        if (!Number.isInteger(end) || end < 1 || end > 24) return res.status(400).json({ error: "O horário final deve ser de 1 a 24." });
        next.endHour = end;
      }
      if (body.minGap != null && body.minGap !== "") {
        const g = Number(body.minGap);
        if (!Number.isInteger(g) || g < 20 || g > 3600) return res.status(400).json({ error: "O intervalo deve ser de 20 a 3600 segundos." });
        next.minGap = g;
      }
      if (body.maxGap != null && body.maxGap !== "") {
        const g = Number(body.maxGap);
        if (!Number.isInteger(g) || g < 20 || g > 7200) return res.status(400).json({ error: "O intervalo máximo deve ser de 20 a 7200 segundos." });
        next.maxGap = g;
      }
      // Reposição automática da fila de hotéis: quando a fila baixa, o sistema busca mais hotéis sozinho.
      if (body.autoRefill === null) delete next.autoRefill;
      else if (body.autoRefill && typeof body.autoRefill === "object") {
        const a = body.autoRefill, regions = (Array.isArray(a.regions) ? a.regions : []).map(r => String(r || "").trim().slice(0, 80)).filter(Boolean).slice(0, 60);
        if (!regions.length) return res.status(400).json({ error: "Informe as regiões para buscar hotéis." });
        next.autoRefill = { on: a.on !== false, regions, keywords: String(a.keywords || "resort, hotel fazenda, pousada de charme, eco resort, glamping").slice(0, 120), min: Math.max(5, Math.min(100, Number(a.min) || 20)), idx: Number((prev.autoRefill || {}).idx) || 0 };
      }
      if (body.boost === null) delete next.boost;
      else if (body.boost && typeof body.boost === "object") {
        const b = body.boost, until = Date.parse(b.until), dl = Number(b.dailyLimit), mg = Number(b.minGap);
        if (!Number.isFinite(until) || until < Date.now() || until > Date.now() + 36 * 3600 * 1000) return res.status(400).json({ error: "O dia especial precisa terminar em até 36 horas." });
        if (!Number.isInteger(dl) || dl < 1 || dl > 200 || !Number.isInteger(mg) || mg < 20 || mg > 3600) return res.status(400).json({ error: "Limite ou intervalo do dia especial inválido." });
        next.boost = { until: new Date(until).toISOString(), dailyLimit: dl, minGap: mg, hotel: b.hotel === true };
      }
      await store.wa.setCfgOverrides(next);
      return res.status(200).json({ ok: true, cfg: sender.settings(next) });
    }
    // "Enviar agora": tenta mandar já o próximo da fila (mesmos freios do envio automático).
    if (body.action === "send-now") {
      const r = await require("./dispatch.js").tick();
      return res.status(200).json(r);
    }
    if (body.action === "conv-get") {
      const key = String(body.key || "").slice(0, 300);
      const conv = key && await store.wa.getConv(key);
      if (!conv) return res.status(404).json({ error: "Conversa não encontrada." });
      return res.status(200).json({ key, name: conv.name || "", number: conv.number || "", status: conv.status, auto: Boolean(conv.auto), resumo: conv.resumo || "", decisor: conv.decisor || "", proximo: conv.proximo || "", temperatura: conv.temperatura || "", indicacoes: conv.indicacoes || [], place: conv.place || null, messages: (conv.messages || []).slice(-200) });
    }
    // Resposta escrita por vocês no painel: sai pelo chip e a IA sai da conversa.
    if (body.action === "conv-send") {
      const key = String(body.key || "").slice(0, 300);
      const text = String(body.text || "").trim();
      if (!text || text.length > 2000) return res.status(400).json({ error: "Escreva a mensagem (até 2000 caracteres)." });
      const conv = key && await store.wa.getConv(key);
      if (!conv || !conv.number) return res.status(404).json({ error: "Conversa não encontrada." });
      if (!(await store.wa.lockConv(key, 30))) return res.status(429).json({ error: "A IA está respondendo essa conversa agora. Tente de novo em alguns segundos." });
      try {
        const id = await evo.sendText(conv.number, text);
        await store.wa.markOurs(id);
        const fresh = (await store.wa.getConv(key)) || conv;
        fresh.messages = fresh.messages || [];
        fresh.messages.push({ from: "nos", text, at: new Date().toISOString(), human: true });
        fresh.auto = false; fresh.alert = false;
        if (fresh.status === "aguardando") fresh.status = "conversando";
        fresh.updatedAt = new Date().toISOString();
        await store.wa.setConv(key, fresh);
        return res.status(200).json({ ok: true });
      } finally { await store.wa.unlockConv(key); }
    }
    if (body.action === "conv-ack") {
      const key = String(body.key || "").slice(0, 300);
      const conv = key && await store.wa.getConv(key);
      if (!conv) return res.status(404).json({ error: "Conversa não encontrada." });
      conv.alert = false; conv.auto = false;
      await store.wa.setConv(key, conv);
      return res.status(200).json({ ok: true });
    }
    // Recomeça a conversa: a IA passa a ignorar o histórico anterior (que fica guardado no painel).
    if (body.action === "conv-fresh") {
      const key = String(body.key || "").slice(0, 300);
      const conv = key && await store.wa.getConv(key);
      if (!conv) return res.status(404).json({ error: "Conversa não encontrada." });
      conv.ugcFrom = new Date().toISOString(); conv.replies = 0; conv.auto = true; conv.status = "conversando";
      conv.resumo = ""; conv.proximo = ""; conv.decisor = ""; conv.temperatura = ""; conv.indicacoes = []; conv.alert = false; conv.pending = false; conv.notified = false;
      if (conv.inbound && !conv.campaign && process.env.WA_INBOUND_CAMPAIGN !== "hotel") conv.campaign = "ugc";
      await store.wa.setConv(key, conv);
      return res.status(200).json({ ok: true });
    }
    // Briefing, roteiros e proposta em texto para a empresa da conversa.
    if (body.action === "conv-brief") {
      const key = String(body.key || "").slice(0, 300);
      const conv = key && await store.wa.getConv(key);
      if (!conv) return res.status(404).json({ error: "Conversa não encontrada." });
      let site = null;
      const web = conv.place && conv.place.website;
      if (web) { try { site = await require("../lib/site.js").fetchSiteSummary(web); } catch {} }
      try {
        const brief = await require("../lib/brief.js").build(conv, site);
        conv.brief = { ...brief, at: new Date().toISOString() };
        await store.wa.setConv(key, conv);
        return res.status(200).json({ brief: conv.brief });
      } catch (e) { return res.status(502).json({ error: "Não consegui montar agora (" + String(e.message || "erro").slice(0, 80) + "). Tente de novo." }); }
    }
    if (body.action === "conv-auto") {
      const key = String(body.key || "").slice(0, 300);
      const conv = key && await store.wa.getConv(key);
      if (!conv) return res.status(404).json({ error: "Conversa não encontrada." });
      conv.auto = Boolean(body.on);
      if (conv.auto) conv.replies = 0;
      await store.wa.setConv(key, conv);
      return res.status(200).json({ ok: true, auto: conv.auto });
    }
    if (body.action !== "send") return res.status(400).json({ error: "Ação inválida." });

    const key = String(body.key || "").slice(0, 300);
    const text = String(body.text || "").trim();
    const lead = body.lead && typeof body.lead === "object" ? body.lead : null;
    if (!key || !lead) return res.status(400).json({ error: "Lugar não informado." });
    if (text.length < 20 || text.length > 2000) return res.status(400).json({ error: "Mensagem vazia ou longa demais. Prepare e revise o texto antes." });
    const out = await dispatch.sendToLead({ key, lead, text, cfg });
    return res.status(out.status).json(out.body);
  } catch (error) {
    return res.status(502).json({ error: "Falha ao falar com a Evolution API: " + error.message });
  }
};
