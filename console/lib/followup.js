// Lembretes automáticos para empresas da campanha UGC que receberam a proposta e não responderam.
// No máximo 2 lembretes por empresa: o primeiro depois de 2 dias, o último depois de 5 dias do primeiro.
const DAY = 86400000;
const AFTER = [2 * DAY, 5 * DAY];
const MAX_AGE = 21 * DAY;

function lastFromUs(conv) {
  for (let i = (conv.messages || []).length - 1; i >= 0; i--) if (conv.messages[i].from === "nos") return Date.parse(conv.messages[i].at) || 0;
  return 0;
}

function isDue(conv, nowMs) {
  if (!conv || conv.campaign !== "ugc" || conv.inbound || conv.auto === false || conv.status !== "aguardando") return false;
  if ((conv.messages || []).some(m => m.from === "hotel")) return false;
  const n = conv.fuCount || 0, last = lastFromUs(conv);
  if (n >= AFTER.length || !last) return false;
  const age = nowMs - last;
  return age >= AFTER[n] && age <= MAX_AGE;
}

function text(conv) {
  const nome = String(conv.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if ((conv.fuCount || 0) === 0) return "Oi, tudo bem? Passando só para saber se você viu minha mensagem sobre os vídeos UGC" + (nome ? " para a " + nome : "") + ". Se fizer sentido, te mando uma proposta sem compromisso 😊";
  return "Oi! Último recado por aqui: se um dia quiser testar vídeos UGC" + (nome ? " para a " + nome : "") + ", é só me chamar. Os pacotes começam a partir de R$ 200. Obrigada pela atenção!";
}

// Envia no máximo um lembrete devido. Respeita pausa, horário, limite do dia e intervalo (quem chama já verificou).
async function sendDue({ store, evo, sender, cfg, now }) {
  const nowMs = now.getTime();
  const convs = await store.wa.recentConvs(300);
  const conv = convs.find(c => isDue(c, nowMs));
  if (!conv || !conv.number) return null;
  if ((await evo.connectionState()) !== "open") return null;
  const msg = text(conv);
  const id = await evo.sendText(conv.number, msg, 3000);
  await store.wa.markOurs(id);
  const { key, ...rest } = conv;
  rest.messages = (rest.messages || []).concat({ from: "nos", text: msg, at: now.toISOString(), auto: true, followup: true });
  rest.fuCount = (conv.fuCount || 0) + 1; rest.updatedAt = now.toISOString();
  await store.wa.setConv(key, rest);
  await store.wa.recordSent(sender.today(now), conv.number, sender.nextAllowed(nowMs, cfg.minGap, cfg.maxGap), conv.campaign);
  await store.wa.log({ at: now.toISOString(), key, name: conv.name, number: conv.number, result: "lembrete", detail: "sem resposta (" + rest.fuCount + "/2)" });
  return { lembrete: conv.name, numero: rest.fuCount };
}

module.exports = { isDue, text, sendDue, AFTER };
