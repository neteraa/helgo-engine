// Lê um resumo público do site do hotel para personalizar a mensagem.
// Protegido contra uso do servidor para acessar endereços internos (SSRF):
// só http(s), portas padrão, e nenhum IP privado, local ou reservado,
// conferido a cada redirecionamento.
const dns = require("dns").promises;
const net = require("net");

const MAX_BYTES = 300 * 1024;
const MAX_REDIRECTS = 3;

function isPrivateIPv4(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19));
}

function isPrivateIP(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (!net.isIPv6(ip)) return true;
  const v = ip.toLowerCase();
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") ||
    v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") ||
    v.startsWith("ff") || v.startsWith("64:ff9b") || v.startsWith("2001:db8");
}

async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("esquema não permitido");
  if (u.username || u.password) throw new Error("URL com credenciais");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error("porta não permitida");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error("host interno");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some(a => isPrivateIP(a.address))) throw new Error("endereço não público");
  return u;
}

async function readLimited(response) {
  const reader = response.body && response.body.getReader ? response.body.getReader() : null;
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  while (total < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  try { await reader.cancel(); } catch {}
  return Buffer.concat(chunks.map(c => Buffer.from(c))).subarray(0, MAX_BYTES).toString("utf8");
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ""; });
}

function meta(html, name) {
  const re = new RegExp('<meta[^>]+(?:name|property)=["\']' + name + '["\'][^>]*>', "i");
  const tag = html.match(re);
  if (!tag) return "";
  const c = tag[0].match(/content=["']([^"']*)["']/i);
  return c ? decodeEntities(c[1]).trim() : "";
}

function extract(html) {
  const title = decodeEntities(((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").replace(/\s+/g, " ").trim());
  const description = meta(html, "description") || meta(html, "og:description");
  const text = decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").trim();
  return { title: title.slice(0, 200), description: description.slice(0, 500), text: text.slice(0, 2500) };
}

// Devolve { title, description, text } ou null se não der para ler.
async function fetchSiteSummary(rawUrl) {
  let url = rawUrl;
  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const u = await assertPublicUrl(url);
      const r = await fetch(u.href, {
        redirect: "manual",
        headers: { "User-Agent": "HelgoProspector/1.0 (+leitura de pagina publica)", Accept: "text/html" },
        signal: AbortSignal.timeout(8000)
      });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
        url = new URL(r.headers.get("location"), u).href;
        continue;
      }
      if (!r.ok || !/html/i.test(r.headers.get("content-type") || "")) return null;
      return extract(await readLimited(r));
    }
  } catch {
    return null;
  }
  return null;
}

// HTML bruto (limitado) de uma página pública, com as mesmas proteções.
async function fetchSiteHtml(rawUrl) {
  let url = rawUrl;
  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const u = await assertPublicUrl(url);
      const r = await fetch(u.href, { redirect: "manual", headers: { "User-Agent": "HelgoProspector/1.0 (+leitura de pagina publica)", Accept: "text/html" }, signal: AbortSignal.timeout(8000) });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location"), u).href; continue; }
      if (!r.ok || !/html/i.test(r.headers.get("content-type") || "")) return null;
      return { html: await readLimited(r), url: u.href };
    }
  } catch { return null; }
  return null;
}

// Contatos públicos que aparecem no site: WhatsApp (wa.me), telefones e Instagram.
function contactsFromHtml(html) {
  const wa = new Set(), tel = new Set(), ig = new Set();
  let m;
  const reWa = /(?:wa\.me\/|(?:api|web)\.whatsapp\.com\/send\/?\?[^"'\s>]*?phone=)\+?(\d{10,13})/gi;
  while ((m = reWa.exec(html))) wa.add(m[1]);
  const reTel = /href=["']tel:([+\d\s().-]{8,20})/gi;
  while ((m = reTel.exec(html))) tel.add(m[1].replace(/[^\d+]/g, ""));
  const reIg = /instagram\.com\/([A-Za-z0-9._]{2,30})/gi;
  while ((m = reIg.exec(html))) { const h = m[1].replace(/\.$/, ""); if (!/^(p|reel|reels|explore|accounts|share|stories|tv|about|developer)$/i.test(h)) ig.add(h); }
  const s = extract(html);
  const site = meta(html, "og:site_name");
  return { whatsapp: [...wa].slice(0, 3), phones: [...tel].slice(0, 3), instagram: [...ig].slice(0, 2), name: (site || s.title.split(/\s[-|–—·]\s/)[0] || "").trim().slice(0, 120), description: s.description };
}


// Sinais de que a empresa já trabalha com criadores de conteúdo / UGC (texto visível do site).
const UGC_SIGNALS = [
  [/\bugc\b|user[- ]generated/i, "fala de UGC no site"],
  [/(seja|torne-se|vire) (uma? )?(nossa|nosso|um[a]?) (criador|embaixador|parceir|creator|afiliad)/i, "convida criadores para o time"],
  [/programa de (embaixador|afiliad|parceria|creator|influenciador)/i, "tem programa de embaixadores/parceiros"],
  [/(criadores?|creators?) de conte[uú]do|conte[uú]do (criado|feito|gerado) por/i, "trabalha com criadores de conteúdo"],
  [/\b(publi|#publi|parceria paga)\b|influenciador/i, "faz publis com influenciadores"]
];
function ugcSignal(html) {
  const text = String(html || "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").slice(0, 400000);
  for (const [re, label] of UGC_SIGNALS) if (re.test(text)) return label;
  return "";
}

module.exports = { ugcSignal, fetchSiteHtml, contactsFromHtml, fetchSiteSummary, isPrivateIP, assertPublicUrl, extract };
