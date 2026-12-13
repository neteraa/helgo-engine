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

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!auth.requireAuth(req, res)) return;
  const cfg = sender.settings();
  if (!evo.config()) return res.status(200).json({ configured: false, reason: "Defina EVOLUTION_URL e EVOLUTION_API_KEY na Vercel." });
  if (!store.isConfigured()) return res.status(200).json({ configured: false, reason: "O envio automático precisa do armazenamento (Upstash) ligado." });

  try {
    if (req.method === "GET") {
      const [state, st, recent] = await Promise.all([evo.connectionState(), store.wa.state(sender.today()), store.wa.recent(10)]);
      return res.status(200).json({ configured: true, state, ...st, ...cfg, recent });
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
      let messageId;
      try {
        messageId = await evo.sendText(jidNumber, text);
      } catch (e) {
        await store.wa.log({ ...entry, result: "falhou", detail: e.message });
        return res.status(502).json({ error: e.message });
      }
      await store.wa.recordSent(sender.today(now), target.number, sender.nextAllowed(now.getTime(), cfg.minGap));
      const prev = contacts[key] || {};
      const record = {
        ...prev, state: "contato_iniciado", whatsapp: text, name: entry.name, phone: target.number,
        sentVia: "evolution", sentAt: entry.at, messageId,
        history: (prev.history || []).concat({ state: "contato_iniciado", at: entry.at, via: "evolution" }).slice(-30),
        updatedAt: entry.at
      };
      await store.setContact(key, record);
      await store.wa.log({ ...entry, result: "enviado", messageId });
      return res.status(200).json({ ok: true, contact: record, count: st.count + 1, dailyLimit: cfg.dailyLimit });
    } finally {
      await store.wa.unlock();
    }
  } catch (error) {
    return res.status(502).json({ error: "Falha ao falar com a Evolution API: " + error.message });
  }
};
