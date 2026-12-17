// Detecta resposta automática (robô/menu/ausência) do hotel, sem gastar IA.
// Em vez de chamar a IA, pede para falar com um atendente ou com o responsável.
const SINAIS = [
  /digite\s*(o\s*)?(n[uú]mero|\d|a op[cç][aã]o)/i, /escolha\s+(uma\s+)?(das\s+)?op[cç](ão|ões|oes)/i, /selecione\s+(uma\s+)?op[cç]/i,
  /menu\s+(principal|de atendimento)|op[cç](ão|ões|oes)\s+abaixo/i, /mensagem\s+autom[aá]tica|resposta\s+autom[aá]tica/i,
  /assistente\s+virtual|atendimento\s+virtual|sou\s+(um|o|a)\s+(rob[oô]|bot|assistente)/i,
  /(em\s+breve|logo)\s+(retornaremos|responderemos|um\s+de\s+nossos)|retornaremos\s+(o\s+)?(seu\s+)?contato/i,
  /nosso\s+hor[aá]rio\s+de\s+atendimento|fora\s+do\s+(nosso\s+)?hor[aá]rio/i,
  /agradecemos\s+(o\s+seu\s+|seu\s+)?contato|obrigad[oa]\s+por\s+entrar\s+em\s+contato/i,
  /seja\s+bem[-\s]?vind[oa].{0,80}(como\s+posso|em\s+que\s+posso|op[cç])/i
];

function pareceRobo(texto) {
  const t = String(texto || "");
  if (t.length < 15) return false;
  const opcoes = (t.match(/(^|\n)\s*(\d{1,2}|[1-9]\ufe0f?\u20e3)\s*[-–.)️⃣]/g) || []).length;
  let pontos = SINAIS.filter(r => r.test(t)).length;
  if (opcoes >= 3) pontos += 2;
  return pontos >= 2 || (pontos >= 1 && opcoes >= 2);
}

// Se o menu tem uma opção de atendente/reservas/humano, responde com o número dela.
function opcaoAtendente(texto) {
  const linhas = String(texto || "").split(/\n/).map(l => l.match(/^\s*(\d{1,2})\s*(?:\ufe0f?\u20e3)?\s*[-–.)]?\s*(.+)$/)).filter(Boolean);
  // Primeiro quem fala com pessoa; depois gerência/comercial; por último reservas/recepção.
  for (const re of [/atendente|humano|pessoa|falar\s+com/i, /ger[eê]ncia|respons[aá]vel|comercial|parceria|outros\s+assuntos/i, /recep[cç][aã]o|reserva/i]) {
    const m = linhas.find(l => re.test(l[2]));
    if (m) return m[1];
  }
  return "";
}

module.exports = { pareceRobo, opcaoAtendente };
