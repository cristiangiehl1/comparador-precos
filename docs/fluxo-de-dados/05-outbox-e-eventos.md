# 5. Outbox e eventos

Objetivo: **publicar as mudanças de preço sem nunca perder nem inventar um evento**, mesmo com falhas e vários
processos rodando em paralelo.

[← Voltar ao índice](README.md)

## Por que um outbox transacional

Gravar no banco **e** publicar numa fila são duas operações que podem falhar separadamente. O outbox resolve isso:
o evento é gravado **na mesma transação** que o estado (tabela `outbox`) e só depois é entregue por um *relay*.

```mermaid
flowchart LR
    subgraph TX["Uma transação"]
      S["UPDATE offers"]
      P["INSERT price_points"]
      E["INSERT outbox"]
    end
    TX -->|COMMIT| R["Relay<br/>(PublishPendingEvents)"]
    R -->|"publica"| PUB["EventPublisher<br/>(log hoje; broker no futuro)"]
    PUB -->|"confirmou"| M["markEventsPublished"]
```

Garantia: **at-least-once**. Um evento pode ser entregue mais de uma vez (ex.: o relay cai entre publicar e marcar),
então o consumidor deve **deduplicar pelo `eventId`**.

## Relay: reservar, publicar, confirmar

```mermaid
sequenceDiagram
    autonumber
    participant R as Relay (PublishPendingEvents)
    participant Repo as OfferRepository
    participant DB as PostgreSQL
    participant P as EventPublisher

    R->>Repo: claimPendingEvents(100, agora, lease 60 s)
    Repo->>DB: UPDATE outbox SET claimed_until, claim_token<br/>FROM (cabeça de cada oferta<br/>FOR UPDATE SKIP LOCKED)
    DB-->>Repo: eventos reservados
    Note over Repo: decodifica cada payload<br/>o que não decodifica vai para quarentena (dead_at)
    Repo-->>R: lote ordenado por seq
    alt lote vazio
        R-->>R: retorna 0
    else
        R->>P: publish(lote)
        alt publicou
            R->>Repo: markEventsPublished(ids)
            Repo->>DB: UPDATE outbox SET published_at = now()
        else publisher falhou
            R->>Repo: releaseEvents(ids)
            Repo->>DB: UPDATE outbox SET claimed_until = NULL
            R-->>R: propaga o erro
        end
    end
```

O `RunCrawlCycle` chama o relay em laço, até devolver 0 (no máximo 100 rodadas por ciclo). Se o relay falha, o erro vai
para `summary.publishError`, **não** derruba o ciclo, e os eventos continuam pendentes para a próxima vez.

## Ordem por oferta com vários relays

Só o evento **mais antigo ainda não publicado de cada oferta** (a "cabeça") pode ser reservado. Os seguintes esperam.

```mermaid
flowchart TD
    subgraph Oferta_A["Oferta A"]
      A1["seq 1<br/>cabeça"] --> A2["seq 4"] --> A3["seq 7"]
    end
    subgraph Oferta_B["Oferta B"]
      B1["seq 2<br/>cabeça"] --> B2["seq 5"]
    end
    subgraph Oferta_C["Oferta C"]
      C1["seq 3<br/>cabeça"]
    end
    A1 -.->|"relay 1 reserva"| R1(("Relay 1"))
    B1 -.->|"relay 2 reserva"| R2(("Relay 2"))
    C1 -.->|"relay 1 reserva"| R1
```

| Situação | Resultado |
|---|---|
| Dois relays rodando ao mesmo tempo | Cada um recebe lotes **disjuntos** (`SKIP LOCKED`); nenhum evento duplicado por reserva |
| Cabeça de uma oferta travada por outro relay | O seguinte dessa oferta **não** vira cabeça, então nunca é entregue antes dela |
| Relay morreu com o lote reservado | Quando o lease (60 s) vence, os eventos voltam à fila |
| Ordem **entre** ofertas diferentes | Não é garantida (e não é necessária) |
| Custo | Cada rodada entrega no máximo um evento por oferta; o laço do ciclo repete até esvaziar |

## Quarentena (evento "veneno")

Um payload que não decodifica (tipo desconhecido, JSON corrompido) **não pode travar a fila**:

```mermaid
flowchart LR
    C["Reservou o lote"] --> D{"Decodifica?"}
    D -- sim --> OK["Segue para publicar"]
    D -- não --> Q["dead_at = now()<br/>(quarentena)"]
    Q --> NEXT["O próximo evento da<br/>oferta vira a cabeça"]
```

Eventos em quarentena ficam na tabela para investigação e não são reentregues. *Pendência:* métrica e alerta para
`dead_at`, além de retenção/expurgo do outbox.

## Contrato dos eventos

| Evento | Campos principais |
|---|---|
| `PriceChanged` | `listingKey`, `previous` (ou nulo), `current`, `at` (preços efetivos, em centavos) |
| `NewLowestPrice` | `listingKey`, `price`, `previous`, `at` |
| `AvailabilityChanged` | `listingKey`, `available`, `at` |
| `OfferMatched` | `listingKey`, `productId`, `previousProductId`, `at` |

Cada registro carrega um `eventId` determinístico (`<listingKey>#<incarnation>#<versão>#<posição>`). No banco, o
payload é `jsonb` (dinheiro em centavos inteiros, datas em ISO 8601), codificado por `event-codec.ts`.

## Hoje e amanhã

| Hoje | Futuro |
|---|---|
| O `EventPublisher` do worker só **registra** o evento no log | Publicar num broker para alertas de preço, read models e notificações |
| Sem broker | Se for **Redis + BullMQ** ou **RabbitMQ**, roda em **Docker** (compose + Testcontainers) |
