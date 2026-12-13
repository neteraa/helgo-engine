// Condições da permuta e estado de cada contato.
// GET  -> { storage: "server"|"none", terms, contacts }
// POST { type: "terms", terms, confirmed }
// POST { type: "contact", key, state, note, name, phone, instagram, whatsapp, instagramMessage }
const auth = require("../lib/auth.js");
const store = require("../lib/store.js");
const shared = require("../shared.js");
const { readJsonBody } = require("../lib/http.js");

function clip(s, n) {
  return String(s == null ? "" : s).slice(0, n);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!auth.requireAuth(req, res)) return;
  if (!store.isConfigured()) {
    if (req.method === "GET") return res.status(200).json({ storage: "none", terms: null, contacts: {} });
    return res.status(503).json({ error: "Armazenamento não configurado.", storage: "none" });
  }
  try {
    if (req.method === "GET") {
      const [terms, contacts] = await Promise.all([store.getTerms(), store.getContacts()]);
      return res.status(200).json({ storage: "server", terms, contacts });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
    if (!auth.sameOrigin(req)) return res.status(403).json({ error: "Origem não permitida." });
    const body = readJsonBody(req);
    if (!body) return res.status(400).json({ error: "JSON inválido." });

    if (body.type === "terms") {
      const terms = shared.cleanTerms(body.terms);
      const saved = { ...terms, confirmed: Boolean(body.confirmed), updatedAt: new Date().toISOString() };
      await store.setTerms(saved);
      return res.status(200).json({ terms: saved });
    }

    if (body.type === "contact") {
      const key = clip(body.key, 300);
      if (!key) return res.status(400).json({ error: "Contato sem identificação." });
      const prev = (await store.getContact(key)) || {};
      const record = { ...prev };
      if (body.state !== undefined) {
        if (!shared.STATE_IDS.includes(body.state)) return res.status(400).json({ error: "Estado inválido." });
        if (body.state !== prev.state) {
          record.state = body.state;
          record.history = (prev.history || []).concat({ state: body.state, at: new Date().toISOString() }).slice(-30);
        }
      }
      for (const [field, max] of [["note", 1000], ["name", 200], ["phone", 30], ["instagram", 60], ["whatsapp", 2000], ["instagramMessage", 2000]]) {
        if (body[field] !== undefined) record[field] = clip(body[field], max);
      }
      record.updatedAt = new Date().toISOString();
      await store.setContact(key, record);
      return res.status(200).json({ key, contact: record });
    }
    return res.status(400).json({ error: "Tipo de registro inválido." });
  } catch (error) {
    return res.status(502).json({ error: error.message });
  }
};
