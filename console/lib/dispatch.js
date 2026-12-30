// Envio da primeira mensagem para um lugar (usado no envio manual e no disparo automático).
const store = require("./store.js");
const evo = require("./evolution.js");
const sender = require("./sender.js");
const voice = require("./voice.js");
const shared = require("../shared.js");

// Manda o áudio com a voz clonada antes do texto, se estiver configurado.
// Falha no áudio não impede o texto.
async function maybeAudio(number, hotelName, campaign) {
  if (!voice.configured()) return { audio: false };
  const terms = shared.cleanTerms((await store.getTerms()) || {});
  const script = campaign === "ugc" ? require("./ugc.js").audioScript(hotelName) : voice.scriptFor(terms.audio, hotelName);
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

// Envia o primeiro contato. Devolve { status, body } no formato da API.
async function sendToLead({ key, lead, text, cfg, campaign, batch, manual }) {
  const target = shared.whatsappTarget(lead);
  if (!target) return { status: 400, body: { error: "Este lugar não tem telefone." } };
  if (!(await store.wa.lock(60))) return { status: 429, body: { error: "Já tem um envio em andamento. Espere um instante." } };
  try {
    const now = new Date();
    const [st0, contacts] = await Promise.all([store.wa.state(sender.today(now)), store.getContacts()]);
    // Envio manual (a pessoa escolheu a empresa): não espera o intervalo do automático, mas respeita limite do dia, horário e pausa.
    const st = manual ? { ...st0, nextAt: 0 } : st0;
    const blocked = new Set(Object.values(contacts).filter(c => c && c.state === "nao_contatar").map(c => shared.digits(c.phone)).filter(Boolean));
    const reason = sender.blockReason({
      st, cfg, nowMs: now.getTime(), hour: sender.hourNow(now), contact: contacts[key],
      numberAlreadySent: await store.wa.alreadySent(target.number), blockedNumbers: blocked, number: target.number
    });
    if (reason) return { status: 409, body: { error: reason } };
    if (campaign !== "ugc" && (await store.wa.hotelCount(sender.today(now))) >= sender.hotelDailyLimit()) {
      return { status: 409, body: { error: "Limite de hotéis de hoje atingido (" + sender.hotelDailyLimit() + " por dia). Amanhã libera de novo." } };
    }
    if ((await evo.connectionState()) !== "open") return { status: 409, body: { error: "O chip não está conectado. Conecte pelo painel antes de enviar." } };

    const jidNumber = await evo.whatsappNumber(target.number);
    const entry = { at: now.toISOString(), key, name: shared.leadName(lead).slice(0, 200), number: target.number };
    if (!jidNumber) {
      await store.wa.log({ ...entry, result: "sem_whatsapp" });
      return { status: 422, body: { error: "Esse número não tem WhatsApp" + (target.landline ? " (é fixo)." : "."), noWhatsapp: true } };
    }
    if (typeof text === "function") text = await text();
    text = String(text || "").trim();
    // Primeira mensagem sempre leva o Instagram da Aline (o hotel quer ver o perfil antes de responder).
    const igAline = String(process.env.ALINE_INSTAGRAM || "hi.alinegirardi").replace(/^@/, "").trim();
    if (igAline && !text.toLowerCase().includes(igAline.toLowerCase())) text += "\n\nMeu Instagram: https://www.instagram.com/" + igAline + "/";
    if (text.length < 20 || text.length > 2000) return { status: 400, body: { error: "Mensagem vazia ou longa demais." } };
    let messageId, audioOut = { audio: false };
    try {
      audioOut = await maybeAudio(jidNumber, entry.name, campaign);
      messageId = await evo.sendText(jidNumber, text, audioOut.audio ? 4000 : 0);
    } catch (e) {
      await store.wa.log({ ...entry, result: "falhou", detail: e.message });
      return { status: 502, body: { error: e.message } };
    }
    await store.wa.recordSent(sender.today(now), target.number, sender.nextAllowed(now.getTime(), cfg.minGap, cfg.maxGap), campaign);
    await store.wa.markOurs(messageId);
    await store.wa.mapNumber(target.number, key);
    if (jidNumber !== target.number) await store.wa.mapNumber(jidNumber, key);
    const ig = shared.instagramProfile(lead);
    const place = { address: String(lead.address || "").slice(0, 300), city: String(lead.city || "").slice(0, 120), state: String(lead.state || "").slice(0, 40), category: String(lead.category || "").slice(0, 80), mapsUrl: shared.safeUrl(lead.mapsUrl) || "", website: shared.safeUrl(lead.website) || "", instagram: ig ? ig.url : "", rating: Number(lead.rating != null ? lead.rating : lead.review_rating) || 0, reviews: Number(lead.reviews != null ? lead.reviews : lead.review_count) || 0 };
    await store.wa.setConv(key, { name: entry.name, number: jidNumber, place, ...(campaign === "ugc" ? { campaign: "ugc", ...(batch ? { batch } : {}) } : {}), auto: true, replies: 0, status: "aguardando", resumo: "", proximo: "", updatedAt: entry.at,
      messages: (audioOut.audio ? [{ from: "nos", text: "(áudio) " + audioOut.script, at: entry.at }] : []).concat({ from: "nos", text, at: entry.at }) });
    const prev = contacts[key] || {};
    const record = {
      ...prev, state: "contato_iniciado", whatsapp: text, name: entry.name, phone: target.number,
      sentVia: "evolution", sentAt: entry.at, messageId,
      history: (prev.history || []).concat({ state: "contato_iniciado", at: entry.at, via: "evolution" }).slice(-30),
      updatedAt: entry.at
    };
    await store.setContact(key, record);
    await store.wa.log({ ...entry, result: "enviado", messageId, detail: audioOut.audio ? "com áudio" : "" });
    return { status: 200, body: { ok: true, contact: record, count: st.count + 1, dailyLimit: cfg.dailyLimit, audio: audioOut.audio, audioError: audioOut.audioError } };
  } finally {
    await store.wa.unlock();
  }
}

module.exports = { maybeAudio, sendToLead };
