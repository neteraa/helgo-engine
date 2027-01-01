// Disparo automático: a cada chamada envia no máximo UM lugar da fila,
// respeitando pausa, horário, limite do dia e intervalo entre envios.
// Pode ser chamado por um agendador (cron) ou pelo painel aberto. Não precisa
// de login: só avança uma fila que alguém aprovou, dentro dos limites.
const store = require("../lib/store.js");
const evo = require("../lib/evolution.js");
const sender = require("../lib/sender.js");
const dispatch = require("../lib/dispatch.js");
const messages = require("../lib/messages.js");
const shared = require("../shared.js");
const { fetchSiteSummary } = require("../lib/site.js");

async function messageFor(lead, campaign) {
  if (campaign === "ugc") {
    const w = shared.safeUrl(lead.website);
    const s = w && !/instagram\.com|facebook\.com|wa\.me|whatsapp\.com/i.test(w) ? await fetchSiteSummary(w) : null;
    return require("../lib/ugc.js").messageFor(lead, s, messages);
  }
  const terms = shared.cleanTerms((await store.getTerms()) || {});
  if (!messages.aiConfigured()) return messages.templateMessages(lead, terms).whatsapp;
  const website = shared.safeUrl(lead.website);
  const igOnly = website && /instagram\.com|facebook\.com|wa\.me|whatsapp\.com/i.test(website);
  const site = website && !igOnly ? await fetchSiteSummary(website) : null;
  try { return (await messages.generateWithClaude(lead, terms, site)).whatsapp; }
  catch (e) {
    if (require("../lib/alerta.js").semCredito(e)) await require("../lib/alerta.js").avisar("credito", "⚠️ Aline UGC Hub: os créditos da IA (Anthropic) acabaram. Os hotéis continuam recebendo mensagem, mas no texto padrão, sem personalizar. Coloque crédito em console.anthropic.com → Billing.");
    return messages.templateMessages(lead, terms).whatsapp;
  }
}

async function tick() {
  if (!evo.config() || !store.isConfigured()) return { skipped: "não configurado" };
  // Repõe a fila de hotéis sozinho quando ela baixa (não impede o envio se der erro).
  let refill = null;
  try { refill = await require("../lib/refill.js").step(store); } catch (e) { refill = { refill: "erro: " + e.message }; }
  const out = await tickSend();
  return refill ? { ...out, ...refill } : out;
}

async function tickSend() {
  const cfg = sender.settings(await store.wa.cfgOverrides());
  const now = new Date();
  const st = await store.wa.state(sender.today(now));
  if (st.paused) return { skipped: "pausado" };
  if (require("../lib/evolution.js").PARADO) return { skipped: "envio parado pelo dono" };
  const h = sender.hourNow(now);
  if (h < cfg.startHour || h >= cfg.endHour) return { skipped: "fora do horário" };
  if (st.count >= cfg.dailyLimit) return { skipped: "limite do dia" };
  // Retomadas agendadas saem no horário que o hotel pediu (antes da fila).
  const fu = await store.wa.dueFollowup(now.getTime());
  if (fu) {
    const conv = await store.wa.getConv(fu.key);
    if (conv && conv.auto !== false && (await evo.connectionState()) === "open") {
      const id = await evo.sendText(fu.number, fu.text, 3000);
      await store.wa.markOurs(id);
      conv.messages.push({ from: "nos", text: fu.text, at: now.toISOString(), auto: true });
      conv.status = "conversando"; conv.followAt = 0; conv.updatedAt = now.toISOString();
      await store.wa.setConv(fu.key, conv);
      await store.wa.log({ at: now.toISOString(), key: fu.key, name: fu.name, number: fu.number, result: "retomada", detail: "no horário que o hotel pediu" });
      return { followup: fu.name };
    }
  }
  if (st.nextAt > now.getTime()) return { skipped: "aguardando intervalo", seconds: Math.ceil((st.nextAt - now.getTime()) / 1000) };
  // Lembretes para quem não respondeu: quando a fila acaba, ou 1 a cada 4 envios para não travar atrás de uma fila grande.
  // Fila de hotéis só anda se alguém religou os hotéis (botão "Retomar envios" no modo hotéis). Assim o UGC da Aline anda sozinho sem soltar a fila antiga.
  const ov = await store.wa.cfgOverrides();
  const front = (await store.wa.queuePeek(1))[0];
  const hotelCap = (await store.wa.hotelCount(sender.today(now))) >= sender.hotelDailyLimit();
  const hotelBlocked = Boolean(front && front.campaign !== "ugc" && (hotelCap || !(ov.hotelOn || (ov.boost && ov.boost.hotel && Date.now() < Date.parse(ov.boost.until)))));
  const qlen = hotelBlocked ? 0 : await store.wa.queueLen();
  if (!qlen || st.count % 4 === 3) {
    const r = await require("../lib/followup.js").sendDue({ store, evo, sender, cfg, now });
    if (r) return r;
  }
  if (!qlen) {
    if (false && !hotelBlocked) await require("../lib/alerta.js").avisar("fila", "🏨 Aline UGC Hub: a fila de hotéis acabou. A busca automática vai procurar hotéis em outra região; se não chegar ninguém novo em 1 hora, abra o painel e faça uma busca.");
    return { skipped: "fila vazia" };
  }
  const terms = await store.getTerms();
  const termsOk = Boolean(terms && terms.confirmed);
  if ((await evo.connectionState()) !== "open") return { skipped: "chip desconectado" };

  // Pula quem não dá para enviar (já contatado, sem WhatsApp...) e tenta o próximo.
  let simples = 0;
  for (let tries = 0; tries < 5; tries++) {
    const it = await store.wa.queuePop();
    if (!it) return { skipped: "fila vazia" };
    // Hotel comum (sem experiência / mal avaliado) sai da fila sem envio e não gasta tentativa.
    if (it.campaign !== "ugc" && !shared.hotelTop(it.lead) && simples++ < 80) { tries--; await store.wa.log({ at: now.toISOString(), key: it.key, name: (it.lead && (it.lead.name || it.lead.title)) || "", result: "pulado", detail: "hotel comum (fora do padrão high ticket)" }); continue; }
    if (it.campaign !== "ugc" && !termsOk) { await store.wa.queuePushFront(it); return { skipped: "condições da permuta não confirmadas" }; }
    const out = await dispatch.sendToLead({ key: it.key, lead: it.lead, text: () => messageFor(it.lead, it.campaign), cfg, campaign: it.campaign, batch: it.batch });
    if (out.status === 200) return { sent: it.lead && (it.lead.name || it.lead.title), audio: out.body.audio };
    if (out.status === 429) { await store.wa.queuePushFront(it); return { skipped: "envio em andamento" }; }
    if (out.status === 409 && /Aguarde|Limite|horário|pausados|chip/.test(out.body.error)) { await store.wa.queuePushFront(it); return { skipped: out.body.error }; }
    await store.wa.log({ at: now.toISOString(), key: it.key, name: (it.lead && (it.lead.name || it.lead.title)) || "", result: "pulado", detail: out.body.error });
  }
  return { skipped: "vários lugares pulados" };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    return res.status(200).json(await tick());
  } catch (e) {
    return res.status(200).json({ error: e.message });
  }
};
module.exports.tick = tick;
