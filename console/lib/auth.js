// Login por senha única do painel.
// Variáveis na Vercel:
//   PROSPECTOR_PASSWORD        senha do painel (obrigatória)
//   PROSPECTOR_SESSION_SECRET  segredo extra para assinar a sessão (opcional, recomendado)
// Trocar qualquer uma das duas derruba todas as sessões abertas.
const crypto = require("crypto");

const COOKIE = "hp_session";
const SESSION_SECONDS = 12 * 60 * 60;

function signingKey() {
  const password = process.env.PROSPECTOR_PASSWORD || "";
  if (password.length < 8) return null;
  return crypto
    .createHash("sha256")
    .update("helgo-prospector-session\0" + password + "\0" + (process.env.PROSPECTOR_SESSION_SECRET || ""))
    .digest();
}

function sign(payload, key) {
  return crypto.createHmac("sha256", key).update(payload).digest("base64url");
}

function createSession(nowMs = Date.now()) {
  const key = signingKey();
  if (!key) return null;
  const exp = Math.floor(nowMs / 1000) + SESSION_SECONDS;
  const payload = "v1." + exp;
  return payload + "." + sign(payload, key);
}

function verifySession(token, nowMs = Date.now()) {
  const key = signingKey();
  if (!key || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp * 1000 < nowMs) return false;
  const expected = Buffer.from(sign(parts[0] + "." + parts[1], key));
  const given = Buffer.from(parts[2]);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

function passwordMatches(candidate) {
  const password = process.env.PROSPECTOR_PASSWORD || "";
  if (password.length < 8) return false;
  const a = crypto.createHash("sha256").update(String(candidate || "")).digest();
  const b = crypto.createHash("sha256").update(password).digest();
  return crypto.timingSafeEqual(a, b);
}

// Usuário do painel: PROSPECTOR_USER na Vercel (padrão "helgo"). Não diferencia maiúsculas.
function panelUser() {
  return String(process.env.PROSPECTOR_USER || "helgo").trim().toLowerCase();
}

function userMatches(candidate) {
  const a = crypto.createHash("sha256").update(String(candidate || "").trim().toLowerCase()).digest();
  const b = crypto.createHash("sha256").update(panelUser()).digest();
  return crypto.timingSafeEqual(a, b);
}

function readCookie(req, name) {
  const header = (req.headers && req.headers.cookie) || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

function sessionCookie(token) {
  return COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + SESSION_SECONDS;
}

function clearCookie() {
  return COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
}

function isConfigured() {
  return signingKey() !== null;
}

function isAuthenticated(req) {
  return verifySession(readCookie(req, COOKIE));
}

// Usado no topo de cada função protegida. Devolve true se pode seguir.
function requireAuth(req, res) {
  if (!isConfigured()) {
    res.status(503).json({ error: "Senha do painel não configurada. Defina PROSPECTOR_PASSWORD (mínimo 8 caracteres) na Vercel.", login: true });
    return false;
  }
  if (!isAuthenticated(req)) {
    res.status(401).json({ error: "Faça login para continuar.", login: true });
    return false;
  }
  return true;
}

// Requisições que mudam algo precisam vir do próprio painel (defesa extra
// além do SameSite=Strict).
function sameOrigin(req) {
  const origin = req.headers && req.headers.origin;
  if (!origin) return true;
  const host = req.headers["x-forwarded-host"] || req.headers.host || "";
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

module.exports = {
  COOKIE, createSession, verifySession, passwordMatches, userMatches, sessionCookie, clearCookie,
  isConfigured, isAuthenticated, requireAuth, sameOrigin, readCookie
};
