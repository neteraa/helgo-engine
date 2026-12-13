# Helgo Prospector — Permuta com hotéis e pousadas

**Status:** especificação inicial aprovada pelo usuário para revisão técnica.  
**Prioridade:** implementar primeiro o fluxo de prospecção e abordagem personalizada para conseguir hospedagens por permuta.  
**Repositório:** `neteraa/helgo-engine`  
**Branch de trabalho:** `mapreach-engine-test`

## 1. Objetivo do produto

O Helgo Prospector deve encontrar hotéis e pousadas e ajudar a iniciar parcerias de hospedagem por permuta. A proposta é oferecer um pacote de divulgação e produção de conteúdo em troca da hospedagem.

Este projeto **não é, nesta primeira etapa, um prospector para vender serviços genéricos de marketing**. O caso de uso inicial e prioritário é exclusivamente a negociação de permutas com estabelecimentos de hospedagem.

## 2. Pacote de contrapartidas

A proposta comercial deve apresentar um pacote que reúna:

- Divulgação do estabelecimento no Instagram;
- Produção de fotos e vídeos do local;
- Criação e publicação de Reels;
- Divulgação nos canais de comunicação dos participantes da parceria.

A comunicação deve explicar a permuta com clareza, mas não pode inventar números de seguidores, alcance, visualizações, entregáveis quantitativos, datas, avaliações ou resultados. Esses dados só podem ser incluídos quando forem fornecidos e confirmados pelo usuário.

A quantidade de conteúdos, canais exatos, período de divulgação, número de diárias e demais condições da permuta ainda precisam ser definidos pelo usuário antes de virarem promessas automáticas nas mensagens.

## 3. Fluxo desejado

1. Usuário informa cidade/região e pesquisa hotéis e pousadas.
2. O sistema coleta e organiza dados públicos disponíveis de cada estabelecimento: nome, categoria, localização, site, telefone, WhatsApp e Instagram, quando encontrados.
3. Antes de gerar as abordagens da campanha, o sistema confirma o propósito e as condições da permuta. O propósito padrão é parceria de hospedagem em troca do pacote de divulgação e conteúdo descrito acima.
4. A IA analisa individualmente cada estabelecimento usando somente informações públicas efetivamente encontradas.
5. Para cada estabelecimento, gera duas mensagens distintas e personalizadas:
   - **WhatsApp:** abordagem natural, curta, profissional e direta, com convite para conversar sobre a permuta.
   - **Instagram:** DM mais curta e conversacional, adequada ao canal.
6. O usuário revisa a mensagem e escolhe iniciar o contato.
7. No WhatsApp, o sistema abre a conversa com o texto preenchido, quando houver número válido. Não envia automaticamente nesta primeira etapa.
8. No Instagram, o sistema abre o perfil encontrado e disponibiliza a DM para copiar. Não presumir que exista uma forma pública e confiável de pré-preencher ou enviar automaticamente uma DM.
9. O sistema registra o estado da abordagem para evitar contatos duplicados e permitir acompanhamento.

## 4. Regras de personalização

- Cada hotel/pousada deve receber uma abordagem própria, não uma mensagem genérica em massa.
- Usar o nome correto do estabelecimento e detalhes relevantes que tenham sido encontrados, como tipo de hospedagem, localização, diferenciais ou informações do site/perfil.
- Não inventar que o estabelecimento tem determinada estrutura, vista, piscina, público, avaliação ou serviço.
- Não fingir que houve visita, experiência anterior ou indicação.
- Diferenciar o texto de WhatsApp do texto de Instagram; não apenas copiar a mesma mensagem nos dois canais.
- Manter tom humano, cordial, comercial e sem excesso de formalidade.
- Incluir convite simples para conversar e avaliar a possibilidade da parceria.
- Respeitar pedidos para não receber novos contatos e evitar abordagens repetidas.

## 5. Integração futura com Evolution API

A integração com a Evolution API é uma etapa posterior, solicitada pelo usuário para automatizar o envio pelo WhatsApp.

Preparar a arquitetura para essa integração, mas manter as seguintes condições:

- A primeira versão deve funcionar com revisão humana e abertura manual das conversas.
- Não colocar credenciais, tokens ou chaves no frontend ou no repositório.
- A integração futura deve ocorrer no backend, com segredos em variáveis de ambiente.
- Antes de qualquer envio automático, exigir configuração explícita da instância, validação do destinatário, controle de duplicidade e registro do resultado.
- Prever limite de envio, tratamento de falhas e mecanismo para interromper a campanha.
- Não automatizar Instagram nesta etapa.

## 6. Interface esperada

Na tela de campanha, incluir os campos de pesquisa de segmento/localização já existentes e um passo de definição da parceria. O usuário deve conseguir revisar o propósito e as condições antes da geração das mensagens.

Na lista de leads, cada hotel/pousada deve apresentar, quando disponíveis:

- Dados básicos do estabelecimento;
- Link do perfil do Instagram;
- Telefone/WhatsApp;
- Mensagem personalizada de WhatsApp;
- Mensagem personalizada de Instagram;
- Ações para abrir o canal e copiar/revisar a mensagem;
- Estado da abordagem (por exemplo: não abordado, preparado, contato iniciado, respondeu, sem interesse).

Os estados devem refletir ações realmente registradas pelo usuário ou pela integração. Não marcar mensagem como enviada só porque o usuário abriu o WhatsApp ou copiou um texto.

## 7. Escopo de implementação por fases

### Fase 1 — Prioridade imediata
- Preservar a busca atual de hotéis e pousadas.
- Organizar os dados por estabelecimento.
- Criar o passo de propósito/condições da permuta.
- Gerar mensagens individualizadas para WhatsApp e Instagram.
- Permitir revisar, copiar e abrir os canais.
- Registrar o estado manual de cada contato.

### Fase 2 — WhatsApp via Evolution API
- Conectar a instância pelo backend.
- Implementar envio controlado e autorizado.
- Registrar status, respostas e falhas.
- Adicionar controles de campanha, limites e prevenção de duplicidade.

### Fora do escopo inicial
- Disparo automático pelo Instagram.
- Prospecção genérica para vender outros serviços/produtos.
- Promessas automáticas de alcance ou entregáveis ainda não confirmados.
- Envio em massa sem revisão, controle e respeito às regras dos canais.

## 8. Infraestrutura já existente — contexto para revisão

O projeto já possui uma primeira estrutura de busca com MapReach no Railway e painel/API na Vercel. O painel atual lista leads e pode exibir contatos e links encontrados. A etapa que falta e passa a ser prioridade é transformar esses dados em abordagens individualizadas para a campanha de permuta.

Referências conhecidas:
- Painel: https://helgo-cloud-console.vercel.app
- Repositório: https://github.com/neteraa/helgo-engine/tree/mapreach-engine-test/console

A infraestrutura existente deve ser inspecionada antes de alterações. Não misturar esta implementação com a API/carteira antiga do Helgo sem plano de integração, backup e validação.

## 9. Decisões confirmadas e pontos pendentes

**Confirmado pelo usuário**
- O primeiro caso de uso é conseguir hospedagens por permuta com hotéis e pousadas.
- A abordagem deve funcionar por WhatsApp e Instagram.
- Cada mensagem deve ser personalizada para o estabelecimento.
- A contrapartida será um pacote que reúne divulgação no Instagram, produção de fotos e vídeos, Reels e divulgação nos canais.
- A Evolution API será considerada posteriormente para automatizar o WhatsApp.

**Ainda precisa ser definido antes de prometer condições específicas**
- Quantidade de fotos, vídeos e Reels;
- Canais e perfis exatos que farão a divulgação;
- Prazo e calendário das publicações;
- Quantidade de diárias e pessoas incluídas na permuta;
- Dados reais de audiência/alcance que possam ser apresentados aos hotéis.

## 10. Critério de aceite da primeira versão

A primeira versão estará pronta quando, para uma lista de hotéis/pousadas encontrados, o usuário conseguir abrir cada lead, visualizar duas mensagens realmente diferentes e personalizadas com base nos dados disponíveis, revisar/copiar cada texto e abrir o canal correspondente sem que o sistema afirme ter enviado algo que não enviou.
