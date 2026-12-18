// Cliente mínimo da Evolution API (v2). Só roda no servidor.
// Variáveis na Vercel:
//   EVOLUTION_URL       endereço do servidor (ex.: https://...up.railway.app)
//   EVOLUTION_API_KEY   chave global (AUTHENTICATION_API_KEY do servidor) — segredo
//   EVOLUTION_INSTANCE  nome da instância (padrão helgo-prospector)
//   WA_SENDER_NUMBER    número do chip, só para gerar código de pareamento (opcional)

function config() {
  const url = (process.env.EVOLUTION_URL || "").replace(/\/+$/, "");
  const key = process.env.EVOLUTION_API_KEY || "";
  const instance = (process.env.EVOLUTION_INSTANCE || "helgo-prospector").replace(/[^a-zA-Z0-9_-]/g, "");
  return url && key ? { url, key, instance } : null;
}

async function call(path, { method = "GET", body, timeout = 20000 } = {}) {
  const c = config();
  if (!c) throw new Error("Evolution API não configurada.");
  const r = await fetch(c.url + path, {
    method,
    headers: { apikey: c.key, "Content-Type": "application/json", Accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout)
  });
  const text = await r.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 300) }; }
  return { ok: r.ok, status: r.status, data };
}

function inst() {
  return encodeURIComponent(config().instance);
}

// "open" = conectado; "close"/"connecting"; "missing" = instância ainda não existe.
async function connectionState() {
  const r = await call("/instance/connectionState/" + inst());
  if (r.status === 404) return "missing";
  if (!r.ok) throw new Error("Evolution respondeu " + r.status);
  return (r.data && r.data.instance && r.data.instance.state) || (r.data && r.data.state) || "close";
}

// Cria a instância se faltar e devolve QR code e código de pareamento.
async function connect() {
  const c = config();
  const number = String(process.env.WA_SENDER_NUMBER || "").replace(/\D/g, "");
  if ((await connectionState()) === "missing") {
    const body = { instanceName: c.instance, integration: "WHATSAPP-BAILEYS", qrcode: true };
    if (number) body.number = number;
    const r = await call("/instance/create", { method: "POST", body });
    if (!r.ok && r.status !== 403 && r.status !== 409) throw new Error("Não consegui criar a instância (" + r.status + ").");
  }
  const r = await call("/instance/connect/" + inst() + (number ? "?number=" + number : ""));
  if (!r.ok) throw new Error("Não consegui gerar o QR code (" + r.status + ").");
  const d = r.data || {};
  const qr = d.base64 || (d.qrcode && d.qrcode.base64) || "";
  return { qr: /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qr) ? qr : "", pairingCode: d.pairingCode || "", state: d.instance && d.instance.state };
}

async function logout() {
  await call("/instance/logout/" + inst(), { method: "DELETE" });
}

// Confere se o número tem WhatsApp. Devolve o número no formato que o WhatsApp usa, ou "".
async function whatsappNumber(number) {
  const r = await call("/chat/whatsappNumbers/" + inst(), { method: "POST", body: { numbers: [number] } });
  if (!r.ok || !Array.isArray(r.data)) throw new Error("Não consegui verificar o número (" + r.status + ").");
  const hit = r.data.find(x => x && x.exists);
  return hit ? String(hit.jid || hit.number || "").split("@")[0].replace(/\D/g, "") : "";
}

// PARADO: o dono mandou parar tudo depois que o WhatsApp derrubou os chips (18/12/2026).
// Enquanto true, nenhuma mensagem (texto ou áudio) sai — disparo, follow-up e respostas
// automáticas incluídos. Para voltar a enviar (chip do hotel e UGC), troque para false.
const PARADO = process.env.WA_ENVIO !== "on";
function parado() {
  if (PARADO) throw new Error("Envio parado pelo dono (chips derrubados pelo WhatsApp). Nada é enviado até liberar.");
}

async function sendText(number, text, delayMs) {
  parado();
  const body = { number, text };
  if (delayMs) body.delay = delayMs; // mostra "digitando…" antes de enviar
  const r = await call("/message/sendText/" + inst(), { method: "POST", body, timeout: 30000 });
  if (!r.ok) throw new Error("Envio recusado pela Evolution (" + r.status + ").");
  return (r.data && r.data.key && r.data.key.id) || "";
}

// Áudio como mensagem de voz (aparece como se tivesse sido gravado na hora).
async function sendAudio(number, base64, delayMs) {
  parado();
  const body = { number, audio: base64, encoding: true };
  if (delayMs) body.delay = delayMs;
  const r = await call("/message/sendWhatsAppAudio/" + inst(), { method: "POST", body, timeout: 45000 });
  if (!r.ok) throw new Error("Envio do áudio recusado pela Evolution (" + r.status + ").");
  return (r.data && r.data.key && r.data.key.id) || "";
}

// Baixa a mídia de uma mensagem recebida (ex.: áudio) em base64.
async function mediaBase64(messageId) {
  const r = await call("/chat/getBase64FromMediaMessage/" + inst(), { method: "POST", body: { message: { key: { id: messageId } }, convertToMp4: false }, timeout: 30000 });
  if (!r.ok || !r.data || !r.data.base64) throw new Error("Não consegui baixar o áudio (" + r.status + ").");
  return { base64: r.data.base64, mimetype: r.data.mimetype || "audio/ogg" };
}

// Liga o aviso de mensagens recebidas (respostas dos hotéis) para o painel.
async function setWebhook(url) {
  const r = await call("/webhook/set/" + inst(), { method: "POST", body: { webhook: { enabled: true, url, byEvents: false, base64: false, events: ["MESSAGES_UPSERT"] } } });
  if (!r.ok) throw new Error("Não consegui ligar o recebimento de respostas (" + r.status + ").");
}

async function getWebhook() {
  const r = await call("/webhook/find/" + inst());
  return r.ok ? r.data : null;
}

// Segredo do endereço do webhook, derivado da chave da Evolution (sem variável nova).
function webhookToken() {
  const c = config();
  return require("crypto").createHash("sha256").update("helgo-webhook\0" + (c ? c.key : "")).digest("hex").slice(0, 40);
}

module.exports = { PARADO, config, connectionState, connect, logout, whatsappNumber, sendText, sendAudio, mediaBase64, setWebhook, getWebhook, webhookToken };
