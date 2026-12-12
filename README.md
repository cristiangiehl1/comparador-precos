<div align="center">

<img src="docs/assets/cover.svg" alt="Comparador de Jogos de Tabuleiro" width="100%"/>

<br/>

**Compare preços de jogos de tabuleiro nas lojas do Brasil, com histórico e alerta de menor preço.**

<br/>

![Status](https://img.shields.io/badge/status-em%20desenvolvimento-f59e0b?style=for-the-badge)
![Node](https://img.shields.io/badge/node-24-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/typescript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/postgresql-17-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/docker-testcontainers-2496ED?style=for-the-badge&logo=docker&logoColor=white)

![DDD](https://img.shields.io/badge/arquitetura-DDD-6366f1?style=flat-square)
![pnpm](https://img.shields.io/badge/monorepo-pnpm-F69220?style=flat-square&logo=pnpm&logoColor=white)
![Testes](https://img.shields.io/badge/testes-node%3Atest%20(198)-22c55e?style=flat-square)
![Next.js](https://img.shields.io/badge/web-Next.js%20(planejado)-000000?style=flat-square&logo=nextdotjs&logoColor=white)
![Fastify](https://img.shields.io/badge/api-Fastify%20(planejado)-000000?style=flat-square&logo=fastify&logoColor=white)
![zod](https://img.shields.io/badge/validação-zod-3E67B1?style=flat-square&logo=zod&logoColor=white)

<img src="docs/assets/divider.svg" alt="" width="100%"/>

</div>

## Índice

- [Sobre o projeto](#sobre-o-projeto)
- [Estado atual](#estado-atual)
- [Como funciona](#como-funciona)
- [Arquitetura](#arquitetura)
- [Subdomínios (DDD)](#subdomínios-ddd)
- [Tecnologias](#tecnologias)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Primeiros passos](#primeiros-passos)
- [Testes](#testes)
- [Decisões de projeto](#decisões-de-projeto)
- [Roadmap](#roadmap)
- [Convenções de contribuição](#convenções-de-contribuição)
- [Documentação relacionada](#documentação-relacionada)

---

## Sobre o projeto

O **Comparador de Jogos de Tabuleiro** coleta as ofertas de jogos de tabuleiro em lojas brasileiras, liga cada
oferta ao jogo correto do catálogo e mostra a melhor compra, com o histórico de preço de cada anúncio.

O problema central não é só coletar preços. É **não errar o jogo**: um jogo base, uma expansão, um kit e uma
edição em outro idioma têm nomes parecidos e preços muito diferentes. Por isso o projeto investe mais em duas
áreas: a **inteligência de preços** e o **casamento oferta ↔ jogo** (matching).

**Princípios**

| Princípio | O que significa na prática |
|---|---|
| Correção antes de cobertura | Oferta incerta vai para revisão humana; nunca é vinculada por palpite. |
| Dinheiro nunca é `float` | Valores em centavos inteiros, imutáveis, com teto de sanidade. |
| Respeito às lojas | `robots.txt`, `User-Agent` identificado, limite de requisições e nenhuma burla de proteção anti-bot. |
| Domínio puro | Regras de negócio sem `fetch`, SQL ou relógio global; tudo por portas e adaptadores. |

## Estado atual

> O projeto está em desenvolvimento. O **núcleo de coleta e preços** está implementado e testado; a **API** e o
> **front** ainda não existem.

| Área | Situação |
|---|---|
| Coleta da Meca dos Jogos (sitemap + página de produto) | ✅ Implementada |
| Histórico de preço, menor preço histórico e eventos (outbox) | ✅ Implementado |
| Matching por GTIN e mapeamento manual | ✅ Implementado |
| Agendamento de coleta (HOT/WARM/COLD, backoff, lease) | ✅ Implementado |
| Ciclo de coleta com disjuntor por loja (`apps/worker`) | ✅ Implementado |
| Executor Postgres (`pg`) e testes em container Docker | ✅ Implementado |
| Entrypoint do worker, cron / fila | ⏳ Planejado |
| Catálogo de jogos | ⏳ Planejado |
| API (Fastify) e front (Next.js) | ⏳ Planejado |
| Amazon (Creators API) e Mercado Livre | ⏳ Planejado |

O detalhamento das próximas entregas está em [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Como funciona

```mermaid
flowchart LR
    A[Sitemap da loja] -->|descobre URLs| B[(Alvos de coleta)]
    B -->|claim com lease| C[Ciclo de coleta]
    C -->|StoreAdapter| D[Oferta observada]
    D --> E[Preços: Offer + histórico]
    D --> F{Matching}
    F -->|GTIN único / manual| G[Oferta ligada ao jogo]
    F -->|incerto| H[Fila de revisão]
    E --> I[(Outbox)]
    G --> I
    I -->|eventos| J[PriceChanged · NewLowestPrice · AvailabilityChanged · OfferMatched]
```

1. **Descoberta:** lê o sitemap da loja e registra cada URL de produto como alvo de coleta.
2. **Coleta:** reserva alvos vencidos (prioridade HOT > WARM > COLD), busca a página e traduz para uma `ObservedOffer`.
3. **Preços:** grava o histórico **só quando o preço muda**, mantém o menor preço e emite eventos pelo outbox transacional.
4. **Matching:** liga a oferta ao jogo por mapeamento manual ou GTIN único sem conflito de título; o nome só sugere.
5. **Resiliência:** falha em massa de uma loja (provável bloqueio) abre um disjuntor e **não** derruba as ofertas dela.

> **Quer o passo a passo detalhado?** Veja a documentação do fluxo de extração e persistência, com diagramas de
> sequência, estados e entidade-relacionamento: [`docs/fluxo-de-dados/`](docs/fluxo-de-dados/README.md).

## Arquitetura

Monorepo [pnpm](https://pnpm.io) com bounded contexts em DDD. Dependências por camada:

```
http ─▶ application ─▶ domain ◀─ infra
```

- `domain` não importa nada de fora do pacote (exceto `shared`): sem rede, SQL ou `Date.now()`.
- Contextos se referenciam por **ID ou evento**, nunca por import de entidade.
- O modelo externo das lojas nunca entra no domínio: os adapters funcionam como camada anticorrupção.

```mermaid
flowchart TB
    subgraph worker[apps/worker · composição]
      W[RunCrawlCycle · syncDiscovery]
    end
    subgraph core[Core]
      P[pricing]
      M[matching]
    end
    I[ingestion]
    S[shared]
    D[db]
    W --> I & P & M
    I & P & M --> S
    P & I -.infra.-> D
```

## Subdomínios (DDD)

| Tipo | Subdomínio | Pacote | Papel |
|---|---|---|---|
| **Core** | Inteligência de Preços | `packages/pricing` | `Offer`, histórico, menor preço, eventos |
| **Core** | Casamento Oferta ↔ Jogo | `packages/matching` | GTIN, mapeamento manual, confiança |
| **Supporting** | Ingestão de Lojas | `packages/ingestion` | Adapters, descoberta, agendamento |
| **Supporting** | Catálogo, Afiliação, Cadastro de Lojas | _planejado_ | Jogos, cliques e lojas |
| **Generic** | Auth, notificações, fila, busca, observabilidade | _adotar solução pronta_ | Sem modelagem própria |

A classificação completa e o mapa de contextos estão em [`AGENTS.md`](AGENTS.md).

## Tecnologias

<table>
  <tr>
    <th>Camada</th>
    <th>Hoje</th>
    <th>Planejado</th>
  </tr>
  <tr>
    <td><b>Linguagem e runtime</b></td>
    <td>TypeScript estrito · Node 24 (type stripping, sem build)</td>
    <td>-</td>
  </tr>
  <tr>
    <td><b>Dados</b></td>
    <td>PostgreSQL 17 · <code>pg</code></td>
    <td>Drizzle · pg-boss</td>
  </tr>
  <tr>
    <td><b>Coleta</b></td>
    <td>cheerio · htmlparser2</td>
    <td>APIs oficiais (Amazon, Mercado Livre)</td>
  </tr>
  <tr>
    <td><b>API</b></td>
    <td>-</td>
    <td>Fastify · Swagger (<code>@fastify/swagger</code>) · zod</td>
  </tr>
  <tr>
    <td><b>Front</b></td>
    <td>-</td>
    <td>Next.js · TanStack · zod · shadcn/ui · GSAP (se houver animação) · three.js (se houver 3D)</td>
  </tr>
  <tr>
    <td><b>Testes</b></td>
    <td><code>node:test</code> · Testcontainers (Postgres em Docker)</td>
    <td>-</td>
  </tr>
</table>

## Estrutura do repositório

```
.
├── apps/
│   └── worker/            # composição: ciclo de coleta e sincronização de descoberta
├── packages/
│   ├── shared/            # Money, URL canônica de anúncio, portas (SqlExecutor, Clock)
│   ├── db/                # migrações SQL e executor pg
│   ├── pricing/           # CORE: Offer, histórico, outbox
│   ├── matching/          # CORE: GTIN e casamento oferta ↔ jogo
│   └── ingestion/         # SUPPORTING: adapters, descoberta, agendamento
├── test-support/          # asserções sobre node:assert e setup global (container Postgres)
├── scripts/               # smoke tests contra a loja real
├── docs/
│   ├── fluxo-de-dados/    # fluxo de extração e persistência (Mermaid)
│   ├── ROADMAP.md         # planejamento das próximas fases
│   └── assets/            # capa e separador do README
├── AGENTS.md              # fonte única de verdade para agentes de IA
└── docker-compose.yml     # Postgres de desenvolvimento
```

## Primeiros passos

**Pré-requisitos**

- [Node.js](https://nodejs.org) 24 ou superior
- [pnpm](https://pnpm.io) 10
- [Docker](https://www.docker.com) (para os testes e para o Postgres de desenvolvimento)

**Instalação**

```bash
pnpm install
```

**Postgres de desenvolvimento** (porta `5433`, para não colidir com outro Postgres local)

```bash
docker compose up -d
```

**Smoke tests contra a loja real** (poucas requisições, `User-Agent` identificado e limite de taxa)

```bash
node scripts/smoke-mecadosjogos.ts   # lê um produto pelo adapter
node scripts/smoke-discovery.ts      # descobre as URLs do sitemap e lê dois produtos
```

> Os scripts fazem requisições reais. Use com moderação e respeite o `robots.txt` da loja.

## Testes

```bash
pnpm test         # suíte completa, em Postgres real num container Docker
pnpm typecheck    # tsc --noEmit
```

- O `globalSetup` sobe **um** Postgres 17 em container (porta aleatória) para toda a suíte; cada teste cria o próprio
  _database_ e o descarta ao final.
- Para usar um Postgres já em execução, defina `TEST_DATABASE_URL`.
- Os adapters de loja são testados com **respostas gravadas** (fixtures), nunca contra a loja real.
- Os repositórios em memória e em Postgres passam pela **mesma suíte de contrato**.

<details>
<summary><b>Regras do código TypeScript sem etapa de build</b></summary>

O Node executa os arquivos `.ts` por _type stripping_, então o código usa só sintaxe apagável:

- sem `enum` nem _parameter properties_ (`erasableSyntaxOnly`);
- imports relativos com extensão `.ts`;
- `import type` para tipos (`verbatimModuleSyntax`).

O `tsc` verifica tudo isso em `pnpm typecheck`.

</details>

## Decisões de projeto

<details>
<summary><b>Preço efetivo, falhas de coleta e matching</b></summary>

- **Preço efetivo:** `min(preço "por", Pix)`; é ele que dispara eventos e define o menor preço histórico.
- **Falhas de coleta:** `404/410` tornam a oferta indisponível na hora; `403/429` nunca a derrubam; as demais só após
  3 falhas seguidas e se a loja não estiver falhando em massa (disjuntor).
- **Matching:** mapeamento manual > GTIN único sem conflito de título > sugestão por nome (nunca vincula sozinho).
  Se o vínculo automático discorda do vínculo atual, vai para revisão em vez de sobrescrever.
- **Eventos:** entrega _at-least-once_ pelo outbox transacional, com `eventId` determinístico; o consumidor deduplica.

As decisões de negócio ainda abertas estão listadas em [`AGENTS.md`](AGENTS.md#decisões-de-negócio-pendentes-assumimos-o-default-confirmar).

</details>

## Roadmap

```mermaid
flowchart LR
    F0[Fase 0<br/>Núcleo de coleta ✅] --> F1[Fase 1<br/>Operação e robustez]
    F1 --> F2[Fase 2<br/>Catálogo e revisão]
    F2 --> F3[Fase 3<br/>API Fastify]
    F3 --> F4[Fase 4<br/>Front Next.js]
    F3 --> F5[Fase 5<br/>Afiliação e cliques]
    F1 --> F6[Fase 6<br/>Mais lojas]
    F4 --> F7[Fase 7<br/>Alertas e produção]
    F5 --> F7
```

Escopo, critérios de aceite e riscos de cada etapa em [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Convenções de contribuição

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org) em português, pequenos e atômicos
  (`feat(pricing): ...`, `fix(ingestion): ...`, `docs: ...`).
- **Antes de abrir PR:** `pnpm typecheck` e `pnpm test` verdes.
- **Core** exige testes de domínio antes da implementação (TDD); **Supporting** exige testes de caso de uso.
- **Segredos:** credenciais só em variáveis de ambiente; nunca versionar `.env`.
- Regras para agentes de IA em [`AGENTS.md`](AGENTS.md) e [`CLAUDE.md`](CLAUDE.md).

## Documentação relacionada

| Documento | Conteúdo |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Subdomínios, mapa de contextos, regras de código, glossário, pendências |
| [`CLAUDE.md`](CLAUDE.md) | Instruções para o Claude Code (importa o `AGENTS.md`) |
| [`docs/fluxo-de-dados/`](docs/fluxo-de-dados/README.md) | Fluxo de extração e persistência em Mermaid: descoberta, coleta, preços, matching, outbox, agendamento e modelo de dados |
| [`docs/api/`](docs/api/README.md) | API Fastify: rotas, decisões, configuração e como rodar |
| [`docs/web/`](docs/web/README.md) | Front Next.js: telas, decisões, configuração e como rodar |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | Planejamento das próximas etapas |

<div align="center">
<img src="docs/assets/divider.svg" alt="" width="100%"/>
<sub>Feito com TypeScript, Postgres e respeito aos robots.txt.</sub>
</div>
