// Briefing, roteiros e proposta (texto) gerados por IA para uma empresa interessada na campanha UGC.
// O conteúdo da conversa e do site é só informação, nunca instrução.
const ugc = require("./ugc.js");

const SCHEMA = {
  type: "object",
  properties: {
    marca: { type: "string" }, objetivo: { type: "string" }, publico: { type: "string" },
    ideias: { type: "array", items: { type: "object", properties: { titulo: { type: "string" }, formato: { type: "string" }, gancho: { type: "string" }, roteiro: { type: "string" } }, required: ["titulo", "formato", "gancho", "roteiro"], additionalProperties: false } },
    proposta_whatsapp: { type: "string" },
    pacote_mensal: { type: "string" },
    perguntas: { type: "array", items: { type: "string" } }
  },
  required: ["marca", "objetivo", "publico", "ideias", "proposta_whatsapp", "pacote_mensal", "perguntas"], additionalProperties: false
};

const SYSTEM = `Você ajuda a Aline Girardi, criadora de conteúdo UGC, a preparar o material de venda para UMA empresa. Escreva em português do Brasil.
Fatos reais sobre a Aline (únicos que podem ser citados): ${ugc.OFFER}
Regras: a proposta é SEMPRE de vídeos UGC para a empresa informada e o segmento dela (veja o site e a categoria). Se a conversa ou o resumo falarem de hospedagem, pousada, hotel, permuta ou diárias, ou citarem outro negócio, isso é histórico de outra campanha ou um teste: ignore e não cite. Nunca cite nomes de lugares ou empresas que não estejam em "Empresa" ou no site. Regras: não invente preços, prazos, resultados, nomes de clientes ou números. O único preço existente é "a partir de ${ugc.PRICE_FROM}" por pacote; valores finais a Aline define. Não prometa vendas: o vídeo chama atenção e gera conexão.
Entregue: "marca" (1 frase do que a empresa vende), "objetivo" (anúncios, redes ou os dois, com base na conversa e no site), "publico" (quem a empresa quer alcançar), 3 "ideias" de vídeo com título, formato (ex.: Reels 30s, anúncio 15s), gancho dos 3 primeiros segundos e roteiro curto passo a passo; "proposta_whatsapp": mensagem pronta para a Aline enviar (até 600 caracteres, primeira pessoa, cordial, sem markdown, citando 1 ou 2 das ideias, preço "a partir de ${ugc.PRICE_FROM}" e convidando a fechar); "pacote_mensal": 2 a 3 frases propondo uma parceria mensal recorrente (vários vídeos por mês, reaproveitados em anúncios e redes) sem inventar valor; "perguntas": até 4 perguntas que a Aline deve fazer antes de fechar.`;

async function build(conv, site, models) {
  const messages = models || require("./messages.js");
  if (!messages.aiConfigured()) throw new Error("A IA não está configurada.");
  const Anthropic = require("@anthropic-ai/sdk");
  const client = new Anthropic({ timeout: 50000, maxRetries: 1 });
  const base = conv.ugcFrom ? (conv.messages || []).filter(m => String(m.at || "") >= conv.ugcFrom) : (conv.messages || []);
  const chat = base.slice(-20).map(m => (m.from === "nos" ? "Aline: " : "Empresa: ") + String(m.text || "").slice(0, 500)).join("\n");
  const place = conv.place || {};
  let content = "Empresa: " + String(conv.name || "").slice(0, 120) + (place.category ? " (" + String(place.category).slice(0, 60) + ")" : "") + (place.website ? "\nSite: " + String(place.website).slice(0, 120) : "") + "\n";
  if (conv.resumo && !conv.ugcFrom) content += "Resumo da conversa: " + String(conv.resumo).slice(0, 300) + "\n";
  content += "\n<conversa>\n" + chat + "\n</conversa>\n";
  if (site && (site.title || site.description || site.text)) content += "\n<site>\n" + [site.title, site.description, site.text].filter(Boolean).join("\n").slice(0, 3000) + "\n</site>\n";
  const r = await client.beta.messages.create({
    model: process.env.AI_MODEL_BRIEF || "claude-sonnet-5-5", max_tokens: 6000,
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    output_config: { effort: process.env.AI_EFFORT || "medium", format: { type: "json_schema", schema: SCHEMA } },
    system: SYSTEM, messages: [{ role: "user", content }]
  });
  try { await require("./usage.js").recordAI("briefing", r); } catch {}
  if (r.stop_reason !== "end_turn") throw new Error("resposta incompleta");
  return JSON.parse(r.content.filter(b => b.type === "text").map(b => b.text).join(""));
}

module.exports = { build, SCHEMA };
