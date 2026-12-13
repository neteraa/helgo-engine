const auth = require("../lib/auth.js");
const store = require("../lib/store.js");
const { readJsonBody, clientIp } = require("../lib/http.js");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    return res.status(200).json({ configured: auth.isConfigured(), authenticated: auth.isAuthenticated(req) });
  }
  if (!auth.sameOrigin(req)) return res.status(403).json({ error: "Origem não permitida." });
  if (req.method === "DELETE") {
    res.setHeader("Set-Cookie", auth.clearCookie());
    return res.status(200).json({ ok: true });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
  if (!auth.isConfigured()) {
    return res.status(503).json({ error: "Senha do painel não configurada. Defina PROSPECTOR_PASSWORD (mínimo 8 caracteres) na Vercel." });
  }
  if (await store.tooManyLoginAttempts(clientIp(req))) {
    return res.status(429).json({ error: "Muitas tentativas. Espere 15 minutos." });
  }
  const body = readJsonBody(req) || {};
  const okUser = auth.userMatches(body.username);
  const okPass = auth.passwordMatches(body.password);
  if (!okUser || !okPass) {
    await new Promise(r => setTimeout(r, 500));
    return res.status(401).json({ error: "Usuário ou senha incorretos." });
  }
  res.setHeader("Set-Cookie", auth.sessionCookie(auth.createSession()));
  return res.status(200).json({ ok: true });
};
