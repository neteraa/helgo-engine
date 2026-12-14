// Service worker mínimo: só habilita a instalação do app. Não guarda nada em cache
// (o painel sempre mostra dados ao vivo e a sessão é protegida por login).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
