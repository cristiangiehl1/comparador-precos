# Fluxo de dados: extração e persistência

Documentação detalhada de **como um preço sai da página de uma loja e chega ao banco**, passo a passo. Todos os
diagramas usam [Mermaid](https://mermaid.js.org) e renderizam direto no GitHub.

> Fonte da verdade é o código. Cada documento aponta os arquivos responsáveis. Se o código mudar o fluxo,
> atualize o diagrama na mesma mudança.

## Índice

| # | Documento | Pergunta que responde |
|---|---|---|
| - | [Visão geral](#visão-geral) | Qual é o caminho completo, de ponta a ponta? |
| 1 | [Descoberta de URLs](01-descoberta-de-urls.md) | Como o sistema descobre quais produtos existem em uma loja? |
| 2 | [Coleta e extração](02-coleta-e-extracao.md) | Como uma página vira uma oferta observada (e o que acontece quando falha)? |
| 3 | [Preços e persistência](03-precos-e-persistencia.md) | Que regras o agregado `Offer` aplica e como grava no Postgres? |
| 4 | [Casamento oferta ↔ jogo](04-matching.md) | Como decide a que jogo a oferta pertence? |
| 5 | [Outbox e eventos](05-outbox-e-eventos.md) | Como as mudanças de preço viram eventos sem perda? |
| 6 | [Agendamento e resiliência](06-agendamento-e-resiliencia.md) | Quando cada alvo é coletado; lease, backoff, disjuntor, desligamento |
| 7 | [Modelo de dados](07-modelo-de-dados.md) | Quais tabelas existem e como se relacionam? |
| 8 | [Seed do catálogo](08-seed-do-catalogo.md) | De onde vêm os primeiros jogos do catálogo? |
| 9 | [Afiliação e cliques](09-afiliacao-e-cliques.md) | Como o link da loja é gerado e o clique é medido? |

## Visão geral

```mermaid
flowchart TB
    subgraph LOJA["Loja (externa)"]
      SM["sitemap.xml"]
      PG["Página de produto<br/>(microdata schema.org)"]
    end

    subgraph ING["ingestion (Supporting)"]
      DISC["Descoberta de URLs"]
      ADP["StoreAdapter<br/>(anticorrupção)"]
      SCH["Alvos de coleta<br/>crawl_targets"]
    end

    subgraph WRK["apps/worker (composição)"]
      SYNC["syncDiscovery"]
      CYC["RunCrawlCycle"]
    end

    subgraph PRC["pricing (Core)"]
      OFF["Offer<br/>(agregado)"]
      OUT[("outbox")]
    end

    subgraph MAT["matching (Core)"]
      MT["MatchListing"]
    end

    DB[("PostgreSQL")]
    REV["Fila de revisão"]
    CONS["Consumidores de eventos<br/>(futuro)"]

    SM -->|"1. lê"| DISC
    DISC --> SYNC
    SYNC -->|"2. upsert em lote"| SCH
    SCH -->|"3. claim com lease"| CYC
    CYC -->|"4. fetchOffers"| ADP
    ADP -->|"HTTP educado"| PG
    ADP -->|"ObservedOffer"| CYC
    CYC -->|"5. registra preço"| OFF
    OFF -->|"6. mesma transação"| DB
    OFF --> OUT
    CYC -->|"7. vincula jogo"| MT
    MT -->|"incerto"| REV
    MT -->|"certo"| OFF
    OUT -->|"8. relay"| CONS
    SCH --- DB
    OUT --- DB
```

### As 8 etapas em uma frase

1. **Descoberta:** lê o sitemap e valida cada URL (host, robots, formato de produto).
2. **Sincronização:** registra as URLs como alvos de coleta, em lote, sem nunca remover nenhum.
3. **Reserva:** o ciclo reserva (lease) os alvos vencidos, os mais prioritários primeiro.
4. **Extração:** o adapter baixa a página e a traduz para uma oferta observada (centavos, GTIN, disponibilidade).
5. **Registro:** o agregado `Offer` aplica as regras de preço e histórico.
6. **Persistência:** estado, pontos de histórico e eventos são gravados **na mesma transação**.
7. **Matching:** liga a oferta ao jogo por mapeamento manual ou GTIN; o incerto vai para revisão humana.
8. **Entrega:** o relay publica os eventos do outbox (at-least-once, ordem por oferta).

### Princípios que atravessam o fluxo

| Princípio | Onde aparece |
|---|---|
| **O modelo da loja nunca entra no domínio** | `StoreAdapter` traduz HTML para `ObservedOffer`; o pricing só recebe centavos e booleanos |
| **Dinheiro é inteiro** | `Money` em centavos; o parser rejeita formatos ambíguos |
| **Falhar fechado** | Página ambígua, preço zero ou moeda diferente de BRL viram erro, nunca um preço chutado |
| **Nada se perde na gravação** | Estado + histórico + eventos em uma transação; evento só sai depois do COMMIT |
| **Um alvo ruim não derruba os outros** | Cada alvo é isolado; erro de persistência é contado e o ciclo segue |
| **Loja bloqueando não derruba ofertas** | `403/429` nunca degradam; falha em massa abre o disjuntor |
| **Vários workers sem conflito** | Lease com dono (`claim_token`), `SKIP LOCKED`, concorrência otimista por `version` |

### Mapa de código

| Etapa | Arquivos |
|---|---|
| Descoberta | `packages/ingestion/src/infra/mecadosjogos/{mecadosjogos-discoverer,product-url,robots}.ts`, `infra/sitemap/parse-sitemap.ts`, `apps/worker/src/sync-discovery.ts` |
| Rede | `packages/ingestion/src/infra/{node-fetcher,throttled-fetcher}.ts` |
| Extração | `packages/ingestion/src/infra/mecadosjogos/{mecadosjogos-adapter,parse-product-page}.ts` |
| Ciclo | `apps/worker/src/run-crawl-cycle.ts`, `scheduler.ts`, `main.ts` |
| Agendamento | `packages/ingestion/src/domain/crawl-target.ts`, `infra/postgres-crawl-target-repository.ts` |
| Preços | `packages/pricing/src/domain/{offer,observation,events}.ts`, `application/*`, `infra/postgres-offer-repository.ts` |
| Matching | `packages/matching/src/application/match-listing.ts`, `domain/{gtin,title}.ts` |
| Esquema SQL | `packages/db/src/migrations.ts` |
