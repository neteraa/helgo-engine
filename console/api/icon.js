// Ícone do app: recorte do rosto da Aline a partir da foto pública do portfólio dela.
// Se a foto não puder ser baixada, cai no ícone "A" estático. Sem login (o navegador precisa buscar o ícone).
const SRC = "https://squirrel-8qr6x4.my.canva.site/alinegirardi-ugc/_assets/media/9bcc97a0f611ed455911d2cbd78a3d1e.png";
const CROP = { left: 575, top: 0, width: 440, height: 440 };
const SIZES = [32, 180, 192, 512];
const cache = new Map();

async function render(size) {
  if (cache.has(size)) return cache.get(size);
  const sharp = require("sharp");
  const r = await fetch(SRC, { signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!r.ok) throw new Error("foto indisponível");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 12e6) throw new Error("foto grande demais");
  const out = await sharp(buf).extract(CROP).resize(size, size).png().toBuffer();
  cache.set(size, out);
  return out;
}

module.exports = async (req, res) => {
  const size = Number(new URL(req.url, "http://x").searchParams.get("s")) || 192;
  const s = SIZES.includes(size) ? size : 192;
  try {
    const png = await render(s);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800");
    return res.status(200).send(png);
  } catch {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.statusCode = 302;
    res.setHeader("Location", s === 32 ? "/icons/favicon-32.png" : s === 180 ? "/icons/apple-touch-icon.png" : s === 512 ? "/icons/icon-512.png" : "/icons/icon-192.png");
    return res.end();
  }
};
module.exports.render = render;
