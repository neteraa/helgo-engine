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

// Manda o áudio com a voz clonada antes do texto, se estiver configurado.
// Falha no áudio não impede o texto.
async function maybeAudio(number, hotelName) {
  if (!voice.configured()) return { audio: false };
  const terms = shared.cleanTerms((await store.getTerms()) || {});
  const script = voice.scriptFor(terms.audio, hotelName);
  if (!script) return { audio: false };
  try {
    const b64 = await voice.speak(script);
    const id = await evo.sendAudio(number, b64, 2000);
    await store.wa.markOurs(id);
    return { audio: true, script };
  } catch (e) {
    return { audio: false, audioError: e.message };
  }
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!auth.requireAuth(req, res)) return;
  const cfg = sender.settings();
  if (!evo.config()) return res.status(200).json({ configured: false, reason: "Defina EVOLUTION_URL e EVOLUTION_API_KEY na Vercel." });
  if (!store.isConfigured()) return res.status(200).json({ configured: false, reason: "O envio automático precisa do armazenamento (Upstash) ligado." });

  try {
    if (req.method === "GET") {
      const [state, st, recent, auto, convs] = await Promise.all([evo.connectionState(), store.wa.state(sender.today()), store.wa.recent(10), store.wa.autoEnabled(), store.wa.recentConvs(30)]);
      let webhook = false;
      if (state === "open") { try { const w = await evo.getWebhook(); webhook = Boolean(w && w.enabled && String(w.url || "").includes("/api/webhook")); } catch {} }
      return res.status(200).json({ configured: true, state, ...st, ...cfg, recent, auto, webhook, aiReplies: Boolean(process.env.ANTHROPIC_API_KEY), voice: voice.configured(), convs: convs.map(c => ({ key: c.key, name: c.name, status: c.status, auto: c.auto, resumo: c.resumo, proximo: c.proximo, updatedAt: c.updatedAt, last: (c.messages || []).slice(-4) })) });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
    if (!auth.sameOrigin(req)) return res.status(403).json({ error: "Origem não permitida." });
    const body = readJsonBody(req) || {};

    if (body.action === "connect") return res.status(200).json(await evo.connect());
    if (body.action === "pause" || body.action === "resume") {
      await store.wa.setPaused(body.action === "pause");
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
      const lead = { name: "Pousada Teste", category: "Pousada", city: "Itapeva" };
      let text;
      try { text = messages.aiConfigured() ? (await messages.generateWithClaude(lead, terms, null)).whatsapp : messages.templateMessages(lead, terms).whatsapp; }
      catch { text = messages.templateMessages(lead, terms).whatsapp; }
      text = "[TESTE] Responda como se fosse a pousada para ver o atendimento automático.\n\n" + text;
      const audioOut = await maybeAudio(jid, lead.name);
      const id = await evo.sendText(jid, text, audioOut.audio ? 4000 : 0);
      const key = "teste:" + jid;
      const at = new Date().toISOString();
      await store.wa.markOurs(id);
      await store.wa.mapNumber(jid, key);
      if (jid !== bp.e164) await store.wa.mapNumber(bp.e164, key);
      await store.wa.setConv(key, { name: "Teste (" + jid + ")", number: jid, auto: true, replies: 0, status: "aguardando", resumo: "", proximo: "", updatedAt: at, messages: [{ from: "nos", text, at }] });
      await store.wa.log({ at, key, name: "Teste", number: jid, result: "teste" });
      return res.status(200).json({ ok: true, text, audio: audioOut.audio, audioError: audioOut.audioError, script: audioOut.script });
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
    const target = shared.whatsappTarget(lead);
    if (!target) return res.status(400).json({ error: "Este lugar não tem telefone." });

    if (!(await store.wa.lock(60))) return res.status(429).json({ error: "Já tem um envio em andamento. Espere um instante." });
    try {
      const now = new Date();
      const [st, contacts] = await Promise.all([store.wa.state(sender.today(now)), store.getContacts()]);
      const blocked = new Set(Object.values(contacts).filter(c => c && c.state === "nao_contatar").map(c => shared.digits(c.phone)).filter(Boolean));
      const reason = sender.blockReason({
        st, cfg, nowMs: now.getTime(), hour: sender.hourNow(now), contact: contacts[key],
        numberAlreadySent: await store.wa.alreadySent(target.number), blockedNumbers: blocked, number: target.number
      });
      if (reason) return res.status(409).json({ error: reason });
      if ((await evo.connectionState()) !== "open") return res.status(409).json({ error: "O chip não está conectado. Conecte pelo painel antes de enviar." });

      const jidNumber = await evo.whatsappNumber(target.number);
      const entry = { at: now.toISOString(), key, name: shared.leadName(lead).slice(0, 200), number: target.number };
      if (!jidNumber) {
        await store.wa.log({ ...entry, result: "sem_whatsapp" });
        return res.status(422).json({ error: "Esse número não tem WhatsApp" + (target.landline ? " (é fixo)." : ".") });
      }
      let messageId, audioOut = { audio: false };
      try {
        audioOut = await maybeAudio(jidNumber, entry.name);
        messageId = await evo.sendText(jidNumber, text, audioOut.audio ? 4000 : 0);
      } catch (e) {
        await store.wa.log({ ...entry, result: "falhou", detail: e.message });
        return res.status(502).json({ error: e.message });
      }
      await store.wa.recordSent(sender.today(now), target.number, sender.nextAllowed(now.getTime(), cfg.minGap));
      // prepara o atendimento das respostas deste lugar
      await store.wa.markOurs(messageId);
      await store.wa.mapNumber(target.number, key);
      if (jidNumber !== target.number) await store.wa.mapNumber(jidNumber, key);
      await store.wa.setConv(key, { name: entry.name, number: jidNumber, auto: true, replies: 0, status: "aguardando", resumo: "", proximo: "", updatedAt: entry.at,
        messages: (audioOut.audio ? [{ from: "nos", text: "(áudio) " + audioOut.script, at: entry.at }] : []).concat({ from: "nos", text, at: entry.at }) });
      const prev = contacts[key] || {};
      const record = {
        ...prev, state: "contato_iniciado", whatsapp: text, name: entry.name, phone: target.number,
        sentVia: "evolution", sentAt: entry.at, messageId,
        history: (prev.history || []).concat({ state: "contato_iniciado", at: entry.at, via: "evolution" }).slice(-30),
        updatedAt: entry.at
      };
      await store.setContact(key, record);
      await store.wa.log({ ...entry, result: "enviado", messageId });
      return res.status(200).json({ ok: true, contact: record, count: st.count + 1, dailyLimit: cfg.dailyLimit, audio: audioOut.audio, audioError: audioOut.audioError });
    } finally {
      await store.wa.unlock();
    }
  } catch (error) {
    return res.status(502).json({ error: "Falha ao falar com a Evolution API: " + error.message });
  }
};
