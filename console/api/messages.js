// POST { lead, terms } -> { whatsapp, instagram, dados_usados, alertas, source, site }
// Só gera texto. Não envia nada.
const auth = require("../lib/auth.js");
const shared = require("../shared.js");
const messages = require("../lib/messages.js");
const { fetchSiteSummary } = require("../lib/site.js");
const { readJsonBody } = require("../lib/http.js");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!auth.requireAuth(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
  if (!auth.sameOrigin(req)) return res.status(403).json({ error: "Origem não permitida." });
  const body = readJsonBody(req);
  if (!body || typeof body.lead !== "object" || !body.lead) return res.status(400).json({ error: "Lead ausente." });
  if (!shared.leadName(body.lead)) return res.status(400).json({ error: "Lead sem nome." });
  const terms = shared.cleanTerms(body.terms);
  if (!body.termsConfirmed) return res.status(400).json({ error: "Revise e confirme as condições da permuta antes de gerar as mensagens." });

  const website = shared.safeUrl(body.lead.website);
  const igOnly = website && /instagram\.com|facebook\.com|wa\.me|whatsapp\.com/i.test(website);
  const site = website && !igOnly ? await fetchSiteSummary(website) : null;

  if (!messages.aiConfigured()) {
    return res.status(200).json({ ...messages.templateMessages(body.lead, terms), source: "modelo", site: Boolean(site) });
  }
  try {
    const out = await messages.generateWithClaude(body.lead, terms, site);
    return res.status(200).json({ ...out, source: "ia", site: Boolean(site) });
  } catch (error) {
    return res.status(502).json({ error: "Não consegui gerar as mensagens agora: " + error.message });
  }
};
