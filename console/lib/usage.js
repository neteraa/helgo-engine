// Registro de custo de cada chamada de IA e de voz.
// Preços (US$ por milhão de tokens) da tabela oficial da Anthropic; dá para
// sobrescrever com AI_PRICE_IN / AI_PRICE_OUT.
const store = require("./store.js");

const PRICES = [
  [/opus-5-5|opus-5/, 4, 20],
  [/sonnet-5-5|sonnet-5/, 2, 10],
  [/haiku-5-5|haiku-5/, 0.1, 0.5],
  [/fable|mythos/, 8, 40]
];

function priceFor(model) {
  if (process.env.AI_PRICE_IN && process.env.AI_PRICE_OUT) return [Number(process.env.AI_PRICE_IN), Number(process.env.AI_PRICE_OUT)];
  const hit = PRICES.find(([re]) => re.test(String(model || "")));
  return hit ? [hit[1], hit[2]] : [4, 20];
}

// micro-dólares de uma resposta da API
function costMicros(model, usage) {
  const [pin, pout] = priceFor(model);
  const u = usage || {};
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
  return input * pin + (u.output_tokens || 0) * pout; // tokens × US$/M = micro-dólares
}

// Busca na web da Anthropic: US$ 10 por mil buscas (além dos tokens).
const SEARCH_MICROS = 10000;
async function recordAI(kind, response) {
  if (!response) return;
  const searches = ((response.usage || {}).server_tool_use || {}).web_search_requests || 0;
  const micros = costMicros(response.model, response.usage) + searches * SEARCH_MICROS;
  await store.addUsage({ usd_micros: micros, ["usd_" + kind]: micros, ["ai_" + kind]: 1, searches, tokens_in: (response.usage || {}).input_tokens || 0, tokens_out: (response.usage || {}).output_tokens || 0 });
}

async function recordVoice(kind, amount) {
  await store.addUsage(kind === "tts" ? { tts_chars: amount, tts_calls: 1 } : { stt_calls: 1 });
}

module.exports = { priceFor, costMicros, recordAI, recordVoice };
