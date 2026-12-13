# Roadmap e planejamento

Planejamento das próximas etapas do **Comparador de Jogos de Tabuleiro**. A ordem respeita dependências e o valor
competitivo: primeiro o que sustenta a confiança nos dados (core), depois o que os expõe ao usuário.

> Sem datas fixas. Cada fase termina quando seus **critérios de aceite** passam em `pnpm test` e `pnpm typecheck`,
> e cada fase é revisada por um revisor crítico antes de seguir (prática já adotada nas fases anteriores).

## Índice

- [Visão geral](#visão-geral)
- [Fase 0 · Núcleo de coleta (concluída)](#fase-0--núcleo-de-coleta-concluída)
- [Fase 1 · Operação e robustez](#fase-1--operação-e-robustez)
- [Fase 2 · Catálogo e revisão](#fase-2--catálogo-e-revisão)
- [Fase 3 · API (Fastify)](#fase-3--api-fastify)
- [Fase 4 · Front (Next.js)](#fase-4--front-nextjs)
- [Fase 5 · Afiliação e cliques](#fase-5--afiliação-e-cliques)
- [Fase 6 · Mais lojas](#fase-6--mais-lojas)
- [Fase 7 · Alertas e produção](#fase-7--alertas-e-produção)
- [Decisões de negócio em aberto](#decisões-de-negócio-em-aberto)
- [Riscos](#riscos)
- [Definição de pronto](#definição-de-pronto)

## Visão geral

| Fase | Entrega | Subdomínio | Depende de | Rigor |
|---|---|---|---|---|
| 0 | Coleta, preços, matching, agendamento | Core + Supporting | - | ✅ feito |
| 1 | Worker em produção, robustez de concorrência | Supporting | 0 | Testes de integração |
| 2 | Catálogo de jogos e fila de revisão persistente | Supporting + Core | 1 | TDD no matching |
| 3 | API de leitura e documentação OpenAPI | Supporting | 2 | Testes de rota |
| 4 | Front de busca, jogo e histórico | Supporting | 3 | Testes de componente |
| 5 | Redirect de afiliado e cliques | Supporting | 3 | Testes de caso de uso |
| 6 | Novas lojas e APIs oficiais | Supporting | 1 | Fixtures por loja |
| 7 | Alertas, observabilidade, deploy | Generic | 4, 5 | Integração |

## Fase 0 · Núcleo de coleta (concluída)

- Adapter da Meca dos Jogos (microdata schema.org com GTIN), descoberta por sitemap, `robots.txt` RFC 9309.
- `Offer` com histórico só em mudança, menor preço, outbox transacional e eventos.
- Matching por mapeamento manual e GTIN; agendamento HOT/WARM/COLD com backoff e lease.
- Ciclo de coleta com disjuntor por loja; testes em Postgres real (Docker).

## Fase 1 · Operação e robustez

**Objetivo:** rodar o worker de verdade e fechar as lacunas apontadas nas revisões críticas.

**Escopo**

1. **Entrypoint do worker** (`apps/worker`): configuração por variáveis de ambiente validadas com zod, logger `pino`,
   desligamento gracioso, composição do `nodeFetcher` com `withThrottle`.
2. **Agendador:** laço próprio sem sobreposição (`Scheduler`) dispara `syncDiscovery` e `RunCrawlCycle`; a fila de coleta é a tabela `crawl_targets` com lease. Broker (Redis + BullMQ ou RabbitMQ) só quando houver consumidor externo dos eventos; nesse caso ele roda em contêiner (compose + Testcontainers).
3. **Lease com dono:** coluna `claim_token`; `save` só vale para quem reservou; lease por alvo ou _heartbeat_.
4. **Relay do outbox:** reserva do lote com `FOR UPDATE SKIP LOCKED`, métrica de eventos em quarentena, política de retenção.
5. **Gravação em lote:** `upsertDiscovered` e pontos/eventos com `unnest` (hoje N+1).
6. **Ciclo de vida dos alvos:** status `ACTIVE/GONE/PAUSED`; marcar `GONE` após N `404` seguidos; pausar loja sem adapter.
7. **Cortesia com a loja:** `robots.txt` vivo (com cache), `Crawl-delay`, `Retry-After`/`429`, `ETag`/`If-Modified-Since`.
8. **Concorrência real:** testes com 2+ conexões (`createTestDb().connect()`): `claimDue` com dois workers,
   deadlock `upsertDiscovered` × `claimDue`, ordem de commit do outbox, dois relays.
9. **Migrações:** um arquivo `.sql` por migração, `transaction: false` para `CREATE INDEX CONCURRENTLY`.

**Critérios de aceite**

- Dois workers em paralelo nunca processam o mesmo alvo nem publicam o mesmo lote fora de ordem por oferta.
- Um sitemap de 50 mil URLs é sincronizado em segundos (lote), sem segurar locks por minutos.
- Falha em massa de uma loja não degrada ofertas e gera log/métrica identificável.

## Fase 2 · Catálogo e revisão

**Objetivo:** ter um catálogo real de jogos e fechar o ciclo humano do matching.

**Escopo**

1. **`packages/catalog`:** `Product` (base/expansão), edição, GTINs, slug, metadados (jogadores, tempo, imagens).
2. **Índice de produtos em Postgres** (`ProductIndex`): GTIN exato + busca textual (`pg_trgm` / FTS) substituindo o índice em memória.
3. **Fila de revisão persistente:** tabela, estados (`PENDENTE/APROVADO/REJEITADO`), quem decidiu e quando.
4. **Aplicação da decisão humana:** aprovar cria o mapeamento manual e dispara `AssignProductToOffer` com `override`.
5. **Invalidação de vínculos** quando o catálogo muda (GTIN reatribuído, jogo mesclado).
6. **Seed inicial** do catálogo (importação com origem e licença documentadas; BGG apenas se os termos permitirem).

**Critérios de aceite**

- Nenhuma oferta é vinculada por similaridade de nome sem aprovação humana.
- Reprocessar o mesmo anúncio não cria revisões duplicadas.
- Cobertura do matching medida num conjunto rotulado (precisão antes de cobertura).

## Fase 3 · API (Fastify)

> **Status:** primeira entrega feita (rotas públicas, revisão administrativa, OpenAPI, limite de taxa; ver [`docs/api/`](api/README.md)). Faltam read model dedicado alimentado pelo outbox, ETag e CDN.

**Objetivo:** expor leitura rápida e documentada.

**Escopo**

- `apps/api` com **Fastify**, **zod** nos schemas de rota e **Swagger/OpenAPI** (`@fastify/swagger`) gerado dos schemas.
- Rotas: busca de jogos, jogo por slug, ofertas ordenadas por preço efetivo, histórico de preço, lojas.
- **Read models** ("melhores ofertas por jogo") alimentados pelos eventos do outbox, sem regra de negócio nas rotas.
- Paginação, ordenação, cache HTTP, limites de taxa e erros padronizados.

**Critérios de aceite**

- Contrato OpenAPI publicado e validado nos testes (respostas casam com o schema).
- Nenhuma regra de negócio em rotas: só adaptação e validação.

## Fase 4 · Front (Next.js)

> **Status:** primeira entrega feita (busca, jogo com ofertas e gráfico, lojas; ver [`docs/web/`](web/README.md)). Faltam páginas de loja, filtros, testes de componente e a medição de Lighthouse.

**Objetivo:** a experiência de comparar e decidir.

**Escopo**

- `apps/web` com **Next.js** (App Router), **TanStack Query** para dados, **zod** para formulários e respostas,
  **shadcn/ui** para componentes.
- Telas: busca, página do jogo (melhores ofertas e histórico em gráfico), páginas de loja, estados vazios e de erro.
- **GSAP** somente se houver animação justificada; **three.js** somente se houver manipulação de objetos 3D.
- Acessibilidade (teclado, contraste), SEO (metadados e dados estruturados) e desempenho (Core Web Vitals).

**Critérios de aceite**

- Todas as leituras passam pela API; nenhuma regra de negócio no front.
- Lighthouse acima de 90 em desempenho e acessibilidade nas páginas principais.

## Fase 5 · Afiliação e cliques

> **Status:** feita a estrutura (redirect seguro, política por loja, cliques pseudonimizados, aviso de afiliado; ver [`docs/fluxo-de-dados/09`](fluxo-de-dados/09-afiliacao-e-cliques.md)). Faltam parâmetros reais de afiliado (dependem de contrato/loja) e retenção dos cliques.

**Objetivo:** monetizar com transparência e medir cliques.

**Escopo**

- Redirect `/go/:offerId` com parâmetros de afiliado por loja (`partnerTag` etc.) e registro de cliques.
- Divulgação clara de que links podem ser de afiliado; sem alterar o preço mostrado.
- Proteção contra abuso (limite por IP, validação de destino na lista de lojas).

**Critérios de aceite**

- O destino do redirect é sempre uma oferta conhecida; nunca uma URL arbitrária (sem _open redirect_).

## Fase 6 · Mais lojas

**Objetivo:** ampliar a cobertura respeitando a ordem de preferência de coleta.

**Ordem de preferência:** API oficial / feed de afiliados → endpoint estruturado da plataforma → JSON-LD → HTML por loja → navegador headless.

**Escopo**

1. **Amazon:** Creators API (`GetItems`, até 10 ASINs; `SearchItems` paginado). Requer credenciais e `partnerTag`.
2. **Mercado Livre:** API oficial com OAuth; mapear vendedor e condição (novo/usado).
3. **Adapters por plataforma:** Shopify (`/products/<handle>.json`), Loja Integrada, Nuvemshop, reaproveitando o contrato `StoreAdapter`.
4. Cadastro de lojas (plataforma, domínio, política de coleta, status).

**Critérios de aceite**

- Cada adapter novo tem fixtures gravadas, teste do `robots.txt` e limite de taxa.
- Credenciais só em variáveis de ambiente; nada em código ou log.

## Fase 7 · Alertas e produção

> **Status:** feita a retenção (job diário do worker apaga eventos publicados do outbox após `RETENTION_OUTBOX_DAYS`=14 e cliques após `RETENTION_CLICKS_DAYS`=400, em lotes; quarentena e pendentes são preservados). Faltam alertas por e-mail, autenticação, métricas/tracing, deploy e backups.

**Escopo**

- Alertas de preço (consumindo `NewLowestPrice`) por e-mail transacional; autenticação com solução pronta (Auth.js ou provedor externo).
- Observabilidade: logs estruturados, métricas (taxa de falha por loja, atraso de coleta, fila de revisão) e tracing.
- Deploy, backups do Postgres, retenção/compactação de histórico, painéis e alertas operacionais.

## Decisões de negócio em aberto

| # | Decisão | Default assumido | Impacto |
|---|---|---|---|
| 1 | Preço efetivo | `min(por, Pix)` | Eventos e menor preço histórico |
| 2 | Limiar de variação para `NewLowestPrice` | Qualquer centavo | Ruído nos alertas |
| 3 | Janela temporal para falhas transitórias | Só contagem (3 seguidas) | Falso "indisponível" |
| 4 | Frequência por faixa | HOT 30 min, WARM 6 h, COLD 24 h | Carga nas lojas |
| 5 | Fonte do catálogo | A definir | Qualidade e licença dos dados |
| 6 | Modelo de monetização | Afiliados | Fases 5 e 6 |

## Riscos

| Risco | Mitigação |
|---|---|
| Vínculo errado (jogo base × expansão × kit) | Matching conservador, revisão humana, GTIN com checksum e conflito de título |
| Bloqueio anti-bot ou mudança de layout da loja | Disjuntor por loja, fixtures, alertas de falha em massa; sem burlar proteções |
| Termos de uso/`robots.txt` das lojas | Respeito estrito, cortesia de requisições, preferir API/feeds oficiais |
| Concorrência entre workers | Lease com dono, `SKIP LOCKED`, testes com conexões reais |
| Crescimento de histórico e outbox | Retenção e compactação planejadas na Fase 7 |
| Dependência de credenciais externas (Amazon, Mercado Livre) | Fase 6 isolada; não bloqueia as demais |

## Definição de pronto

Uma entrega só está pronta quando:

1. `pnpm typecheck` e `pnpm test` passam (Postgres real em container).
2. Há testes no nível exigido pelo subdomínio (domínio no core; caso de uso no supporting).
3. O `AGENTS.md` reflete o estado e as pendências.
4. Um revisor crítico explorou falhas e gaps, e os achados relevantes foram corrigidos ou registrados.
5. Os commits são semânticos e atômicos.
