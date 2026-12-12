# 7. Modelo de dados

As tabelas do Postgres e como se relacionam. A fonte é `packages/db/src/migrations.ts`; as migrações rodam no boot do
worker (idempotentes, cada uma em uma transação, com lock consultivo).

[← Voltar ao índice](README.md)

## Diagrama entidade-relacionamento

```mermaid
erDiagram
    offers ||--o{ price_points : "histórico de mudanças"
    offers ||--o{ outbox : "eventos (por listing_key)"
    crawl_targets }o..o{ offers : "mesma loja + URL (sem FK)"
    products ||--o{ product_gtins : "GTINs do jogo"
    review_items }o..o| products : "decisão humana (por ID, sem FK)"
    manual_mappings }o..o| products : "por ID, sem FK"

    offers {
        text listing_key PK "loja + URL canônica"
        text store_id
        text url
        int version "concorrência otimista"
        bigint incarnation "geração da oferta"
        text product_id "jogo vinculado (nulo se ainda não)"
        int price_from_cents
        int price_to_cents
        int pix_price_cents
        boolean available
        timestamptz observed_at
        timestamptz last_event_at "relógio de ordenação"
        int lowest_effective_cents "menor preço histórico"
        int last_notified_cents "último PriceChanged"
        int consecutive_failures
        timestamptz updated_at
    }

    price_points {
        text listing_key PK,FK
        timestamptz at PK
        boolean available PK
        int price_from_cents
        int price_to_cents
        int pix_price_cents
    }

    outbox {
        bigserial seq PK
        text event_id UK "determinístico"
        text listing_key
        text type
        jsonb payload
        timestamptz occurred_at
        timestamptz published_at "entregue"
        timestamptz dead_at "quarentena"
        timestamptz claimed_until "lease do relay"
        text claim_token
        int attempts "falhas de publicação do evento"
    }

    products {
        text id PK
        text slug UK
        text name
        text kind "BASE ou EXPANSION"
        text name_search "texto normalizado para FTS"
    }

    product_gtins {
        text gtin PK "14 dígitos"
        text product_id PK,FK
    }

    manual_mappings {
        text store_id PK
        text url PK "canônica"
        text product_id
        text decided_by
    }

    review_items {
        text store_id PK
        text url PK "canônica"
        text status "PENDING, APPROVED ou REJECTED"
        jsonb result "motivo e candidatos"
        text product_id
        text decided_by
        timestamptz decided_at
        timestamptz applied_at "decisão aplicada na oferta"
    }

    crawl_targets {
        text store_id PK
        text url PK
        text tier "HOT, WARM ou COLD"
        timestamptz next_run_at
        timestamptz last_modified "do sitemap"
        int consecutive_errors
        int consecutive_not_found "404/410 seguidos"
        text status "ACTIVE, GONE ou PAUSED"
        timestamptz claimed_until "lease do worker"
        text claim_token
    }
```

> `crawl_targets` e `offers` pertencem a **contextos diferentes** (ingestão e preços) e por isso **não têm chave
> estrangeira** entre si: compartilham apenas a identidade (loja + URL). Contextos se referenciam por ID, nunca por
> acoplamento de esquema.

## Tabelas

### `offers` (agregado `Offer`)

Uma linha por anúncio (`listing_key`). Guarda o **estado atual**; o passado fica em `price_points`.

| Restrição (CHECK) | Garante |
|---|---|
| `version >= 1` | Toda linha persistida já teve uma gravação |
| `price_from_cents > 0` e `price_to_cents > 0` | Sem preço zero |
| `price_to_cents <= price_from_cents` | "Por" nunca maior que "de" |
| `pix_price_cents` nulo, ou `> 0` e `<= price_to_cents` | Pix coerente |
| `lowest_effective_cents` nulo ou `> 0` | Menor preço válido |
| `consecutive_failures >= 0` | Contador sadio |

Índice `offers_product_idx (product_id, available, price_to_cents)` parcial (`product_id IS NOT NULL`): base para
"melhores ofertas por jogo".

### `price_points` (histórico)

Série de **mudanças** (não de leituras). A chave primária `(listing_key, at, available)` torna a gravação **idempotente**:
repetir o mesmo ponto não duplica. Chave estrangeira para `offers`.

### `outbox` (eventos pendentes)

| Coluna | Papel |
|---|---|
| `seq` | Ordem global de inserção (a ordem por oferta decorre dela) |
| `event_id` (único) | Idempotência: o mesmo evento nunca entra duas vezes |
| `published_at` | Marca a entrega confirmada |
| `claimed_until`, `claim_token` | Lease do relay (reserva temporária do lote) |
| `attempts` | Falhas individuais de publicação; ao chegar a 5, o evento vai para quarentena |
| `dead_at` | Quarentena (evento ilegível ou rejeitado repetidamente) |

Índices parciais cobrem só o que ainda está pendente (`published_at IS NULL AND dead_at IS NULL`).

### `crawl_targets` (fila de coleta)

É a **fila de trabalho** da ingestão: `next_run_at` define quando o alvo vence, `claimed_until`/`claim_token` formam o
lease, `status` controla o ciclo de vida. Índice parcial `crawl_targets_due_idx (next_run_at) WHERE status = 'ACTIVE'`.

## Do dado bruto ao banco

```mermaid
flowchart LR
    HTML["HTML da loja"] --> OO["ObservedOffer<br/>(Money, Date)"]
    OO --> RI["RecordObservedOfferInput<br/>(centavos inteiros)"]
    RI --> OFF["Offer<br/>(valida e normaliza)"]
    OFF --> SNAP["OfferSnapshot"]
    SNAP --> T1[("offers")]
    OFF --> PT["PricePoint[]"] --> T2[("price_points")]
    OFF --> EV["OfferEventRecord[]"] --> ENC["event-codec<br/>(centavos, ISO 8601)"] --> T3[("outbox.payload")]
```

## Migrações

`001_pricing`, `002_crawl_targets` (base), `003_outbox_delivery` (lease, token, tentativas, índice por oferta) `004_crawl_targets_lifecycle` (token, status, 404 seguidos), `005_catalog` (jogos e GTINs, índice FTS) `006_matching_review` (fila de revisão e mapeamentos manuais) e `007_review_applied` (controle de aplicação da decisão). Migração aplicada **nunca** é editada: mudanças entram em uma nova.

## Observações de implementação

- **Tipos:** `bigint` (`incarnation`, `seq`) chega do driver `pg` como texto; o código converte com `Number(...)`.
- **Timestamps:** `timestamptz`, com precisão de milissegundos no lado JavaScript; o banco compara em UTC.
- **Lotes:** pontos e eventos são gravados com `INSERT ... SELECT ... unnest(...)`, em uma instrução por tabela.
- **Parâmetros:** todo SQL usa parâmetros posicionais; não há SQL dinâmico montado com dados externos.
- **Testes:** rodam em Postgres 17 real num contêiner Docker; cada teste cria o próprio *database*.
