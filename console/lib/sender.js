// Regras do envio automático pelo WhatsApp. Cada envio é um clique da pessoa
// num lead revisado; aqui ficam os freios: pausa geral, limite por dia,
// intervalo aleatório entre envios, horário comercial, sem repetir número,
// respeito a "não contatar" e registro de tudo.
const shared = require("../shared.js");

const TZ = "America/Sao_Paulo";

// over: ajustes salvos pelo painel (limite do dia e horário). Valem acima das variáveis da Vercel.
function settingsBase(over) {
  const n = (v, d, min, max) => { const x = Number(v); return Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : d; };
  const [h0, h1] = String(process.env.WA_HOURS || "8-19").split("-").map(Number);
  let o = over && typeof over === "object" ? over : {};
  // Dia especial (ex.: rodada de hotéis): limite e intervalo próprios só até o horário marcado; depois volta sozinho ao normal.
  const b = o.boost;
  if (b && typeof b === "object" && Date.now() < Date.parse(b.until)) o = { ...o, ...(b.dailyLimit ? { dailyLimit: b.dailyLimit } : {}), ...(b.minGap ? { minGap: b.minGap } : {}) };
  const start = Number.isInteger(o.startHour) ? o.startHour : (Number.isInteger(h0) ? h0 : 8);
  const end = Number.isInteger(o.endHour) ? o.endHour : (Number.isInteger(h1) ? h1 : 19);
  return {
    dailyLimit: n(o.dailyLimit != null ? o.dailyLimit : process.env.WA_DAILY_LIMIT, 15, 1, 200),
    minGap: n(o.minGap != null ? o.minGap : process.env.WA_MIN_GAP_SECONDS, 900, 20, 3600),
    // maxGap: teto do intervalo aleatório (padrão: o dobro do mínimo).
    maxGap: 0,
    startHour: Math.max(0, Math.min(23, start)),
    endHour: Math.max(1, Math.min(24, end))
  };
}

function withMax(cfg, o) {
  const mx = Number(o && o.maxGap);
  cfg.maxGap = Number.isFinite(mx) && mx >= cfg.minGap ? Math.min(7200, mx) : cfg.minGap * 2;
  return cfg;
}

function settings(over) {
  const o = over && typeof over === "object" ? over : {};
  const b = o.boost && Date.now() < Date.parse(o.boost.until) ? o.boost : null;
  return withMax(settingsBase(over), b && b.minGap ? { maxGap: b.maxGap } : o);
}

function today(now = new Date()) {
  return now.toLocaleDateString("sv-SE", { timeZone: TZ });
}

function hourNow(now = new Date()) {
  return Number(now.toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
}

// Próximo envio liberado: intervalo mínimo + até 100% a mais, aleatório.
function nextAllowed(nowMs, minGap, rand = Math.random, maxGap) {
  if (typeof rand === "number") { maxGap = rand; rand = Math.random; }
  const top = Number.isFinite(maxGap) && maxGap >= minGap ? maxGap : minGap * 2;
  return nowMs + Math.round((minGap + (top - minGap) * rand()) * 1000);
}

// Decide se pode enviar antes de falar com a Evolution. Devolve null ou o motivo.
function blockReason({ st, cfg, nowMs, hour, contact, numberAlreadySent, blockedNumbers, number }) {
  if (st.paused) return "Envios pausados. Retome no painel para continuar.";
  if (hour < cfg.startHour || hour >= cfg.endHour) return "Fora do horário de envio (" + cfg.startHour + "h às " + cfg.endHour + "h, horário de Brasília).";
  if (st.count >= cfg.dailyLimit) return "Limite de hoje atingido (" + cfg.dailyLimit + " mensagens). Amanhã libera de novo.";
  if (st.nextAt > nowMs) return "Aguarde " + Math.ceil((st.nextAt - nowMs) / 1000) + " segundos antes do próximo envio.";
  if (contact && contact.state === "nao_contatar") return "Este lugar pediu para não ser contatado.";
  if (contact && shared.CONTACTED_STATES.includes(contact.state)) return "Este lugar já foi contatado.";
  if (blockedNumbers.has(number)) return "Este número pertence a um lugar que pediu para não ser contatado.";
  if (numberAlreadySent) return "Este número já recebeu mensagem antes.";
  return null;
}

module.exports = { settings, today, hourNow, nextAllowed, blockReason };

// Teto fixo de hotéis por dia (contra ban). O painel não consegue passar disso.
module.exports.hotelDailyLimit = () => {
  const x = Number(process.env.HOTEL_DAILY_LIMIT);
  return Number.isFinite(x) && x >= 1 ? Math.min(15, Math.floor(x)) : 15;
};
