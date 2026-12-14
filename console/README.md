# Helgo Prospector

Painel web para achar hotéis e pousadas no Google Maps (motor MapReach no Railway) e preparar, para cada um, uma mensagem de permuta personalizada para WhatsApp e Instagram.

## Estrutura
- `index.html`, `app.js`, `shared.js`: o painel (com login).
- `api/login.js`: entrada e saída com senha única (cookie de sessão assinado, 12 horas).
- `api/mapreach.js`: proxy para o motor; o token do motor fica só no servidor.
- `api/state.js`: guarda as condições da permuta e o estado de contato de cada lugar.
- `api/messages.js`: lê o site do lugar e gera as duas mensagens (IA ou modelo simples).
- `lib/`: autenticação, armazenamento (Upstash Redis), leitura segura de sites e geração das mensagens.
- `test/`: testes (`npm test`).

## Variáveis de ambiente na Vercel
Obrigatórias:
- `PROSPECTOR_PASSWORD`: senha do painel (mínimo 8 caracteres). Sem ela o painel fica travado.
- `MAPREACH_URL` e `MAPREACH_TOKEN`: endereço e token do motor no Railway (já existentes).

Recomendadas:
- `PROSPECTOR_SESSION_SECRET`: texto aleatório longo para assinar a sessão.
- `ANTHROPIC_API_KEY`: liga as mensagens escritas por IA. Sem ela, o painel usa um modelo simples.
- Integração Upstash Redis da Vercel (`KV_REST_API_URL` e `KV_REST_API_TOKEN`, ou `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`): guarda condições e contatos no servidor e limita tentativas de senha. Sem ela, os registros ficam só no navegador.

WhatsApp automático (Fase 2, Evolution API):
- `EVOLUTION_URL`: endereço do servidor Evolution (v2.3.x).
- `EVOLUTION_API_KEY`: chave global do servidor (`AUTHENTICATION_API_KEY`). Segredo.
- `EVOLUTION_INSTANCE` (padrão `helgo-prospector`) e `WA_SENDER_NUMBER` (número do chip, para o código de pareamento).
- Freios: `WA_DAILY_LIMIT` (padrão 15), `WA_MIN_GAP_SECONDS` (padrão 900, ou seja, 15 a 30 minutos entre envios; o intervalo real é aleatório até o dobro), `WA_HOURS` (padrão `8-19`, horário de Brasília).
- Precisa do Upstash ligado. Cada envio é um clique num lugar revisado; nada sai em massa.

Atendimento automático das respostas:
- Botão "Ligar respostas automáticas" no painel: cadastra na Evolution o aviso de mensagens recebidas (`/api/webhook`, protegido por um segredo derivado da chave da Evolution).
- A IA só responde números que nós contatamos, usa só as condições da permuta, e passa a conversa para a pessoa quando o hotel topa, pergunta algo que ela não sabe, manda áudio/foto ou chega a 8 respostas. Se alguém responder pelo celular, a IA sai daquela conversa.
- `WA_REPLY_HOURS` (padrão `0-24`, responde a qualquer hora), `WA_IGNORE_TEAM=on` (ignora o número da equipe; por padrão todos são atendidos) e `AI_REPLY_EFFORT` (padrão `low`).

Opcionais: `AI_MODEL` (padrão `claude-opus-5-5`) e `AI_EFFORT` (padrão `medium`).

Nunca grave senhas, tokens ou chaves no Git. A Vercel instala as dependências de `console/package.json`.

## Como usar
1. Entre com a senha.
2. Preencha e confirme as condições da permuta. Campos vazios nunca aparecem nas mensagens.
3. Busque hotéis e pousadas por cidade.
4. Em cada lugar, toque em "Preparar mensagens", revise e edite.
5. WhatsApp: abre a conversa com o texto pronto (celular primeiro; se só houver fixo, o botão vira "Tentar WhatsApp no fixo", porque muitos hotéis usam WhatsApp Business no fixo).
6. Instagram: copia a mensagem e abre o perfil; cole na DM e envie.
7. Depois de enviar, marque "Contato iniciado". Abrir o canal não marca nada sozinho.

Não há envio automático. Disparo em massa de DM no Instagram pode bloquear a conta e vai contra as regras da plataforma. O envio automático por WhatsApp é feito um lugar por vez, pelo botão "Enviar pelo chip", com os freios acima. Instagram continua manual.
