# CLAUDE.md

@AGENTS.md

## Documentação do fluxo de dados

Passo a passo da extração e persistência (Mermaid): [`docs/fluxo-de-dados/README.md`](docs/fluxo-de-dados/README.md). Detalhes e índice em `AGENTS.md`.

## Resumo dos subdomínios (detalhes e mapa de contextos em AGENTS.md)

- **Core:** Inteligência de Preços (`pricing`), Casamento Oferta↔Jogo (`matching`).
- **Supporting:** Catálogo (`catalog`), Ingestão de Lojas (`ingestion`), Afiliação e Cliques (`affiliate`), Cadastro de Lojas.
- **Generic:** autenticação, notificações, fila, busca, observabilidade, CDN. Adotar solução pronta.

## Instruções para o Claude

- Antes de criar código, identifique em qual subdomínio a mudança cai e siga o nível de rigor dele (TDD no core).
- Nunca coloque regra de negócio em `apps/web` nem nas rotas Fastify; vá para `application/` e `domain/`.
- Não importe `domain/` de outro bounded context. Use ID ou evento.
- Ao propor nova funcionalidade que não cabe em nenhum subdomínio, pare e pergunte antes de criar um contexto novo.
- Se reclassificar um subdomínio, atualize a tabela em `AGENTS.md` na mesma mudança.
- Antes de mexer em coleta, extração, matching, persistência de preços, outbox ou agendamento, leia `docs/fluxo-de-dados/` (README e o documento da etapa). Ao alterar esse fluxo, atualize os diagramas Mermaid na mesma mudança.
- Para documentação de bibliotecas e APIs (Fastify, Next.js, Drizzle, Amazon Creators API, Mercado Livre), consulte o Context7 antes de escrever código.
