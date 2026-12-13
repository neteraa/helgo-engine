# Helgo Prospector

Painel web e proxy serverless para o motor MapReach executado no Railway.

## Estrutura
- `console/index.html`: painel web, pesquisa por segmento/cidade e carteira de leads.
- `console/api/mapreach.js`: proxy serverless; mantém o token do motor no servidor.
- O motor de coleta é executado no serviço Railway `mapreach-engine-test`, no branch `mapreach-engine-test`.

## Configuração do painel
Variáveis privadas na Vercel:
- `MAPREACH_URL`: URL pública do serviço Railway.
- `MAPREACH_TOKEN`: token de API do MapReach.

Nunca grave tokens, chaves ou credenciais no Git.

## Dados exibidos
Cada lead pode incluir nome, categoria, endereço, telefone, e-mail, site, links sociais e URL do Google Maps. O painel transforma telefone em link de ligação, usa links públicos de WhatsApp quando encontrados (ou abre conversa pelo número informado) e identifica perfis públicos do Instagram quando disponíveis.

## Execução
O painel consulta a API MapReach e não depende do computador do usuário. O estado das campanhas e os resultados ficam no armazenamento persistente do serviço Railway.
