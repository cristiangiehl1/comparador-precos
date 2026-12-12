# AGENTS.md — Comparador de Jogos de Tabuleiro

Comparador de preços de jogos de tabuleiro no Brasil: coleta ofertas de lojas
(Amazon, Mercado Livre, lojas em Shopify/Loja Integrada/Nuvemshop etc.), liga cada
oferta ao jogo correto e mostra a melhor compra com histórico de preço.

Fonte única de verdade para qualquer agente de IA. O `CLAUDE.md` importa este arquivo.

## Stack

- Monorepo pnpm: `apps/web` (Next.js, App Router), `apps/api` (Fastify), `apps/worker` (consumidores da fila).
- Postgres + Drizzle. Fila: pg-boss. Validação: zod. Testes: `node:test` nativo (Node 24, TypeScript por type stripping; sem Vitest/tsx). Regras do código TS: só sintaxe apagável (sem enum nem parameter properties), imports relativos com extensão `.ts`, `import type` para tipos (`erasableSyntaxOnly` + `verbatimModuleSyntax`). Asserções em `test-support/expect.ts` (camada fina sobre `node:assert`).
- Next.js só renderiza e consome a API. **Nenhuma regra de negócio em `apps/web`.**

### Infraestrutura em contêiner (regra)

Todo serviço de infraestrutura que o projeto passar a usar **roda em Docker**, sem exigir instalação local:

- **Desenvolvimento:** serviço no `docker-compose.yml`, com porta publicada só em `127.0.0.1` e `healthcheck`.
- **Testes:** contêiner descartável via Testcontainers (porta aleatória), subido no `test-support/global-setup.ts`, como já é feito com o Postgres.
- Se a fila/mensageria for **Redis + BullMQ** ou **RabbitMQ**, o Redis/RabbitMQ entra no compose e nos testes, e a escolha é registrada aqui. Hoje **não há broker**: a fila de coleta é a tabela `crawl_targets` (lease) e a entrega de eventos usa o outbox em Postgres; o broker só entra quando houver consumidor externo dos eventos (`EventPublisher`).
- Em Windows, use `127.0.0.1` (não `localhost`) ao conectar nos contêineres.

### Tecnologias definidas para o front e a API

**`apps/web` (Next.js)**
- **TanStack** (TanStack Query para dados vindos da API; Table/Form onde fizerem sentido).
- **zod** para validar formulários e respostas da API.
- **shadcn/ui** como base dos componentes.
- **GSAP** somente se houver animação (skills `gsap-*`); sem animação, não adicionar.
- **three.js** somente se houver manipulação de objetos 3D; não adicionar sem essa necessidade.

**`apps/api` (Fastify)**
- **Swagger/OpenAPI** (`@fastify/swagger`) para documentar a API.
- **zod** nos schemas de rota (validação e tipos), integrado ao Swagger.

Antes de escrever código com qualquer uma delas, consultar a documentação atual via Context7.

## Subdomínios (Domain-Driven Design estratégico)

Classificação por **valor competitivo**. Ela decide quanto investimos de modelagem,
teste e cuidado em cada área.

### Core domain — o que nos diferencia (investir mais, modelar com rigor, DDD tático completo)

| Subdomínio | Pacote | Responsabilidade |
|---|---|---|
| **Inteligência de Preços** | `packages/pricing` | `Offer`, `PriceHistory`, `Money`. Regras: só registra no histórico quando o preço muda; menor preço histórico; "é um bom preço?"; indisponibilidade após N falhas seguidas; `priceTo <= priceFrom`. |
| **Casamento Oferta ↔ Jogo (Matching)** | `packages/matching` | Decide a qual jogo/edição uma oferta de loja pertence (EAN/GTIN, mapeamento manual, similaridade de nome) e com que confiança. Separa jogo base de expansão, edição e kit. Errar aqui apresenta o preço errado ao usuário. |

### Supporting — necessários, mas não diferenciam (modelagem simples, pode ser CRUD + serviços)

| Subdomínio | Pacote | Responsabilidade |
|---|---|---|
| **Catálogo de Jogos** | `packages/catalog` | `Product`, edição, EAN, slug, metadados (jogadores, tempo, imagens). Pode ser enriquecido por fontes externas (ex.: BGG). |
| **Ingestão de Lojas** | `packages/ingestion` | `StoreAdapter` por plataforma/loja, agendamento por prioridade, retry/circuit breaker. Traduz formatos externos para `ObservedOffer` (camada anticorrupção). |
| **Afiliação e Cliques** | `packages/affiliate` | Redirect `/go/:offerId`, parâmetros de afiliado (`partnerTag` etc.), registro de cliques. |
| **Cadastro de Lojas** | `packages/pricing` (módulo `store`) ou `packages/ingestion` | Loja, plataforma, domínio, política de coleta e status. Promover a pacote próprio se crescer. |

### Generic — problema resolvido no mercado (comprar/adotar, não construir; modelagem mínima)

| Subdomínio | Solução | Observação |
|---|---|---|
| Autenticação / identidade | Auth.js / provedor externo | Só se houver login (listas, alertas). |
| Notificações (e-mail/push de alerta de preço) | Serviço de e-mail transacional | Domínio só emite o evento `PriceDropped`. |
| Fila e agendamento | pg-boss | Infraestrutura, fora do domínio. |
| Busca textual | Postgres FTS (evoluir p/ Meilisearch/Typesense) | |
| Observabilidade, logs, feature flags | pino, OpenTelemetry, serviço de flags | |
| Imagens / CDN | Storage + CDN gerenciados | |

> Regra de bolso: se um subdomínio `Generic` começar a ter regra própria nossa,
> reclassifique-o e documente o motivo aqui.

## Documentação do fluxo de dados

O caminho completo de um preço, da loja até o banco, está documentado em **[`docs/fluxo-de-dados/`](docs/fluxo-de-dados/README.md)** (diagramas Mermaid):

| Documento | Assunto |
|---|---|
| [`01-descoberta-de-urls.md`](docs/fluxo-de-dados/01-descoberta-de-urls.md) | Sitemap, validação de URL, robots, sincronização dos alvos |
| [`02-coleta-e-extracao.md`](docs/fluxo-de-dados/02-coleta-e-extracao.md) | Ciclo de coleta, classificação de falhas, camada de rede, adapter e parser |
| [`03-precos-e-persistencia.md`](docs/fluxo-de-dados/03-precos-e-persistencia.md) | Regras do agregado `Offer`, gravação transacional, eventos |
| [`04-matching.md`](docs/fluxo-de-dados/04-matching.md) | Árvore de decisão oferta ↔ jogo, GTIN, similaridade |
| [`05-outbox-e-eventos.md`](docs/fluxo-de-dados/05-outbox-e-eventos.md) | Outbox transacional, relay, ordem por oferta, quarentena |
| [`06-agendamento-e-resiliencia.md`](docs/fluxo-de-dados/06-agendamento-e-resiliencia.md) | Worker, tiers, lease com dono, disjuntor, desligamento |
| [`07-modelo-de-dados.md`](docs/fluxo-de-dados/07-modelo-de-dados.md) | Tabelas, restrições e relacionamentos |
| [`08-seed-do-catalogo.md`](docs/fluxo-de-dados/08-seed-do-catalogo.md) | Seed inicial do catálogo a partir da Meca dos Jogos (`scripts/seed-catalog.ts`) |
| [`09-afiliacao-e-cliques.md`](docs/fluxo-de-dados/09-afiliacao-e-cliques.md) | `/go/:offerId`, política de links, cliques pseudonimizados |

**Regra:** mudou o fluxo de extração, matching, persistência, eventos ou agendamento? Atualize o diagrama e o texto correspondentes **na mesma mudança**. Leia esses documentos antes de alterar qualquer uma dessas áreas.

## Mapa de contextos (relações entre bounded contexts)

```
catalog  <-- (ids) --  matching  --> pricing
                          ^             ^
                          |             |  eventos: PriceChanged, NewLowestPrice, AvailabilityChanged, OfferMatched
                      ingestion --------+
                          (ACL: adapters traduzem lojas -> ObservedOffer)
affiliate --(offerId)--> pricing   (somente leitura)
```

- `ingestion` é **upstream** do `matching` e do `pricing`; o modelo externo das lojas **nunca** vaza para dentro do domínio.
- `matching` é o **único** que conhece como ligar oferta a jogo; `pricing` recebe `productId` já decidido.
- `catalog` não depende de nenhum outro contexto. Contextos se referenciam por **ID**, nunca por import de entidade.
- Comunicação entre contextos: eventos de domínio ou interfaces de aplicação. Proibido importar `domain/` de outro pacote.

## Estrutura de cada bounded context

```
packages/<contexto>/src/
  domain/        # Entities, Value Objects, Aggregates, Domain Events, interfaces de repositório (portas)
  application/   # Casos de uso (orquestram o domínio; sem HTTP, sem SQL)
  infra/         # Drizzle, fila, clientes HTTP, relógio (adaptadores)
  http/          # Rotas Fastify: só adaptação e validação (zod)
```

Dependências: `http -> application -> domain` e `infra -> domain`. O `domain` não importa nada de fora do próprio pacote (exceto `packages/shared`).

## Regras de código

- **Dinheiro:** sempre `Money` (centavos inteiros + moeda). Nunca `number` com float.
- **Domínio puro:** sem `fetch`, sem SQL, sem `Date.now()` (use a porta `Clock`).
- **Core** exige testes de domínio unitários antes de implementar (TDD). **Supporting** exige testes de caso de uso. **Generic** não precisa de testes próprios, só de teste de integração do ponto de uso.
- Adapters de loja são testados com **respostas gravadas** (fixtures), nunca contra a loja real no CI.
- Linguagem ubíqua em português nos termos de negócio (Oferta, Jogo, Loja, Preço, Histórico); código em inglês. Mantenha o glossário abaixo atualizado.

## Ordem de preferência para coletar uma loja

1. API oficial / feed de afiliados (Amazon Creators API, Mercado Livre API, Awin/Lomadee/Rakuten).
2. Endpoint estruturado da plataforma (ex.: Shopify `/products/<handle>.json`) via adapter por plataforma.
3. JSON-LD `schema.org/Product` na página.
4. HTML com seletores por loja (último recurso).
5. Navegador headless (somente se exigir JS).

Respeitar `robots.txt`, termos da loja, rate limit e `User-Agent` identificado. Não contornar proteções anti-bot.

## Glossário (linguagem ubíqua)

- **Jogo (Product):** item do catálogo, base ou expansão. **Edição:** variante (idioma, versão).
- **Oferta (Offer):** preço de um jogo em uma loja/vendedor num instante.
- **Oferta observada (ObservedOffer):** dado bruto traduzido de uma loja, ainda sem jogo associado.
- **Preço de/por:** `priceFrom` (cheio) / `priceTo` (à vista ou com desconto).
- **Histórico de preço:** série de mudanças de preço; só grava quando muda.
- **Confiança do match:** grau de certeza de que a oferta é daquele jogo; abaixo do limiar vai para revisão humana.

## Segredos e dados

- Credenciais (Amazon, Mercado Livre) só em variáveis de ambiente; nunca em código ou logs.
- Não versionar `.env`.

## Estado atual da implementação

Pacotes (todos com testes; `pnpm test`, `pnpm typecheck`):

- `packages/shared`: `Money` (centavos, imutável, `parseBRL` estrito), `canonicalListingUrl` (identidade ÚNICA de URL, usada por pricing e matching), portas `Clock` e `SqlExecutor`.
- `packages/db`: migrações SQL (`offers`, `price_points`, `outbox`, `crawl_targets`) e executor `pg` (`createPgExecutor`, pool com transação em conexão exclusiva). Testes rodam em **Postgres real num container Docker** (Testcontainers; um DATABASE novo por teste). Dev: `docker compose up -d` (porta 5433).
- `packages/ingestion` (supporting): `StoreAdapter`, `ProductUrlDiscoverer`, `HttpFetcher`; loja **Meca dos Jogos** (microdata schema.org com GTIN; sitemap; robots RFC 9309 embutido); `nodeFetcher` (redirects só para hosts permitidos, limite de corpo/tempo) e `withThrottle`; agendamento (`CrawlTarget`: faixas HOT/WARM/COLD, jitter, backoff exponencial) com repositório em memória e Postgres (claim com `FOR UPDATE SKIP LOCKED` + lease).
- `packages/pricing` (core): agregado `Offer` (concorrência otimista por `version`, histórico só quando muda, preço efetivo = min(por, Pix), observação atrasada, falhas tipadas), outbox transacional + `PublishPendingEvents`, repositórios em memória e Postgres com a MESMA suíte de contrato.
- `packages/matching` (core): `Gtin` (checksum + faixas não globais), `MatchListing` (manual > GTIN único sem conflito de título; nome só sugere), `MatchResult` auditável.
- `apps/api` (Fastify + zod + Swagger): busca/lista/detalhe de jogos, histórico, lojas e revisão administrativa. Documentação em [`docs/api/README.md`](docs/api/README.md).
- `apps/api` (Fastify + zod + Swagger): busca/lista/detalhe de jogos, histórico, lojas e revisão administrativa. Documentação em [`docs/api/README.md`](docs/api/README.md).
- `packages/affiliate`: `ResolveOfferRedirect` (destino só de oferta conhecida, política de hosts/parâmetros por loja), cliques com IP pseudonimizado; exposto pela API em `/go/:offerId`.
- `apps/web` (Next.js 16, TanStack Query, shadcn/ui, Tailwind v4): busca, página do jogo (ofertas + gráfico) e lojas. Documentação em [`docs/web/README.md`](docs/web/README.md). `packages/api-contract` guarda os schemas zod compartilhados com a API.
- `apps/worker`: `syncDiscovery` e `RunCrawlCycle` (composition root: ingestion -> pricing -> matching -> outbox; catálogo e fila de revisão persistentes).

Eventos reais do pricing: `PriceChanged`, `NewLowestPrice`, `AvailabilityChanged`, `OfferMatched` (com `eventId` determinístico; entrega at-least-once, consumidor deduplica).

### Decisões de negócio PENDENTES (assumimos o default; confirmar)

1. **Preço efetivo:** hoje é `min(preço "por", Pix)`; eventos e menor preço histórico usam ele. Alternativa: tratar Pix como informação à parte.
2. **Falhas de coleta:** 404/410 tornam a oferta indisponível na hora; demais erros só após 3 falhas seguidas, sem janela mínima de tempo.
3. **Alerta de menor preço:** sem limiar mínimo de variação (qualquer centavo abaixo do piso dispara `NewLowestPrice`); o 1º piso não dispara.
4. **Frequência:** HOT 30 min, WARM 6 h, COLD 24 h (±10%); nada ainda promove alvos para HOT/WARM por demanda.

### Lacunas conhecidas (próximos passos)

- Processo/entrypoint do worker e `pg-boss`/cron para disparar `syncDiscovery` e `RunCrawlCycle`.
- `robots.txt` vivo (hoje espelho estático), `Crawl-delay`, `Retry-After`/429, ETag/`If-Modified-Since`, `AbortSignal`, observabilidade.
- `catalog`: já existe (`Product`, repositórios, índice Postgres FTS, migração 005) e a fila de revisão/mapeamentos manuais são persistentes (migração 006). A decisão humana é aplicada na oferta com `override` (`apply-review-decisions`, migração 007). Seed inicial por `scripts/seed-catalog.ts` (provisório, fonte: Meca dos Jogos). Faltam: fonte definitiva do catálogo, invalidação de vínculos quando o catálogo muda e API de revisão.
- Adapters Amazon (Creators API) e Mercado Livre; outros adapters por plataforma.
- Front Next.js; read model dedicado alimentado pelo outbox (a API consulta as tabelas de escrita); ("melhores ofertas por jogo"); retenção/compactação de histórico; paginação.

### Pendências apontadas pelas revisões críticas e ainda NÃO corrigidas

**Fase 1 (revisão crítica), ainda abertas:** throttle é por processo (N workers = N× a taxa; rodar 1 worker por loja ou compartilhar o limite); `claimPendingEvents` e o outbox sem retenção (custo cresce com o backlog); shutdown sem `AbortSignal` (espera o ciclo) e `LEASE_MS` fixo; discovery com falha no boot só repete no intervalo; `claimDue` por tier pode privar COLD (falta aging); URLs do sitemap não canonicalizadas; reativação manual de GONE inexistente; relay só registra eventos em log (sem broker, o payload completo vai para o log).

*(As pendências abaixo são anteriores à Fase 1; várias já foram resolvidas — lease com dono, batch `unnest`, `status`, relay com lease, entrypoint do worker — e serão limpas na próxima revisão do roadmap.)*

- **Concorrência real entre sessões ainda sem teste dedicado:** `createTestDb().connect()` já abre conexões extras, mas faltam os cenários (`claimDue` com 2 workers, deadlock `upsertDiscovered`×`claimDue`, ordem de commit do outbox).
- **Lease de alvo sem dono:** `save` não confere um token; worker lento pode sobrescrever o lease de outro. Precisa de `claim_token` e lease por alvo/heartbeat.
- **Relays concorrentes** publicam em duplicidade (at-least-once; consumidor precisa deduplicar por `eventId` e tolerar reordenação por versão). Falta lock/lease no outbox, retenção e métrica de eventos em quarentena (`dead_at`).
- **`upsertDiscovered` e gravação de pontos/eventos são N+1** (precisam de upsert em lote com `unnest`); alvos 404 eternos e órfãos nunca são desativados (falta `status`).
- `splitStatements` das migrações é ingênuo (`;` dentro de string, `CREATE INDEX CONCURRENTLY`).
- `withThrottle` ainda não é composto no entrypoint do worker (ninguém monta o `nodeFetcher` real).
- `price_points` com mesmo instante e preço diferente: primeiro vence (documentar na suíte de contrato).
- Fila de revisão em memória; falhas TRANSIENT sem janela temporal; `Retry-After`/429 não honrados; sniffing de charset; redirect final não exposto.
- Decisão de negócio: vínculo automático que discorda do atual vai para revisão (`ProductConflictError`); trocar exige `override` (decisão humana).
