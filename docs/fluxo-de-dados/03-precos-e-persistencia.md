# 3. Preços e persistência

Objetivo: aplicar as regras de preço no agregado `Offer` e gravar o resultado no Postgres sem perder nem duplicar nada.

[← Voltar ao índice](README.md)

## Caso de uso `RecordObservedOffer`

```mermaid
flowchart TD
    I["RecordObservedOfferInput"] --> G["clampToNow(observedAt)<br/>rejeita data mais de 5 min no futuro;<br/>limita ao 'agora'"]
    G --> K["ListingKey = loja + URL canônica"]
    K --> RT["withRetry (até 8 tentativas,<br/>backoff exponencial com jitter)"]
    RT --> F["findByKey"]
    F -- "não existe" --> N["Offer.firstObserved"]
    N --> ADD["repo.add"]
    ADD -- "AlreadyExistsError<br/>(corrida de criação)" --> RT
    F -- "existe" --> OB["offer.observe"]
    OB --> RS{"requiresSave()?"}
    RS -- "não (leitura idêntica)" --> SKIP["Não grava:<br/>sem escrita, sem bloat"]
    RS -- sim --> SV["repo.save"]
    SV -- "ConcurrencyError" --> RT
```

- **Identidade:** a `ListingKey` é `"<loja> <URL canônica>"`. A URL canônica remove `www.`, fragmento, parâmetros de
  rastreio (`utm_*`, `gclid`...), ordena a query e tira a barra final. O mesmo cálculo é usado pelo matching.
- **Leitura idêntica não grava:** só persiste se algo mudou ou se passou 1 hora desde a última gravação (*heartbeat*
  do "visto em").
- **Corrida entre workers:** quem perde a corrida de versão recebe `ConcurrencyError`, relê o estado atual e reaplica.

## Regras do agregado `Offer`

### Normalização da observação

| Entrada | Tratamento |
|---|---|
| Data inválida, "por" menor ou igual a zero | Rejeita (`InvalidObservationError`) |
| "De" menor que "por" | "De" passa a ser igual ao "por" |
| Pix maior que o "por" ou zero | Pix descartado |

**Preço efetivo** = o menor entre o "por" e o Pix. É ele que dispara eventos e define o menor preço histórico.

### `observe`: o que muda a cada leitura

```mermaid
flowchart TD
    O["observe(leitura)"] --> L{"observedAt <= lastEventAt?"}
    L -- "sim (atrasada ou mesmo instante)" --> LATE["Não altera estado nem histórico.<br/>Só pode BAIXAR o menor preço."]
    L -- não --> RESET["Zera o contador de falhas;<br/>lastEventAt = observedAt"]
    RESET --> PC{"Disponível e preço efetivo<br/>diferente do último NOTIFICADO?"}
    PC -- sim --> EV1["Evento PriceChanged"]
    PC -- não --> AV
    EV1 --> AV{"Disponibilidade mudou?"}
    AV -- sim --> EV2["Evento AvailabilityChanged"]
    AV -- não --> LOW
    EV2 --> LOW{"Disponível e preço efetivo<br/>abaixo do menor histórico?"}
    LOW -- sim --> EV3["Evento NewLowestPrice<br/>(o 1º piso não dispara)"]
    LOW -- não --> PT
    EV3 --> PT{"De, por ou Pix mudou,<br/>ou a disponibilidade mudou?"}
    PT -- sim --> POINT["Novo ponto no histórico"]
    PT -- não --> NOP["Sem ponto novo"]
    POINT --> ST["Estado atual = leitura"]
    NOP --> ST
```

Pontos de atenção:

- O histórico guarda **só mudanças** (série de pontos), nunca uma linha por leitura.
- `PriceChanged` compara com o último preço **notificado**, não com o último lido. Assim, se o preço muda enquanto a
  oferta está indisponível, o consumidor ainda recebe o novo preço quando ela volta.
- Leitura atrasada nunca cria ponto de histórico: um ponto no passado "vazaria" para o futuro da série.
- O menor preço só considera ofertas **disponíveis**.

### `markFetchFailed`: falhas de coleta

```mermaid
stateDiagram-v2
    [*] --> Disponivel
    Disponivel --> Disponivel: leitura ok (zera falhas)
    Disponivel --> Disponivel: falha TRANSIENT (1 ou 2 seguidas)
    Disponivel --> Indisponivel: falha NOT_FOUND (imediato)
    Disponivel --> Indisponivel: 3 falhas TRANSIENT seguidas
    Indisponivel --> Disponivel: leitura ok e disponível
    note right of Indisponivel
        Gera AvailabilityChanged(false)
        e um ponto no histórico.
    end note
```

Falha com data anterior ao último evento é ignorada (já houve evento mais recente).

### Vínculo com o jogo (`assignProduct`)

- Sem vínculo prévio: vincula e emite `OfferMatched`.
- Mesmo jogo: nada acontece.
- **Outro jogo** (e sem `override`): lança `ProductConflictError`. O chamador manda para revisão em vez de sobrescrever.
  Só uma decisão humana (`override`) troca um vínculo existente.

## Gravação transacional

O repositório Postgres grava **tudo ou nada**:

```mermaid
sequenceDiagram
    autonumber
    participant UC as Caso de uso
    participant O as Offer (agregado)
    participant R as PostgresOfferRepository
    participant DB as PostgreSQL

    UC->>O: changes()
    O-->>UC: expectedVersion, nextVersion, snapshot,<br/>newPoints, events (com eventId)
    UC->>R: save(offer)
    R->>DB: BEGIN
    R->>DB: UPDATE offers SET ... version = next<br/>WHERE listing_key = ? AND version = expected
    alt 0 linhas afetadas
        R->>DB: ROLLBACK
        R-->>UC: ConcurrencyError (outro worker ganhou)
    else 1 linha
        R->>DB: INSERT INTO price_points ... unnest<br/>ON CONFLICT DO NOTHING
        R->>DB: INSERT INTO outbox ... unnest<br/>ON CONFLICT (event_id) DO NOTHING
        R->>DB: COMMIT
        R->>O: markPersisted(nextVersion)
        R-->>UC: ok
    end
```

| Garantia | Como é obtida |
|---|---|
| **Sem perda de atualização** | `UPDATE ... WHERE version = esperada`; quem perde relê e reaplica |
| **Sem criação duplicada** | `INSERT ... ON CONFLICT DO NOTHING`; zero linhas vira `AlreadyExistsError` |
| **Evento nunca sai sem o estado** | Estado, histórico e outbox no mesmo `COMMIT` |
| **Agregado só avança depois do COMMIT** | `markPersisted` roda após a transação confirmar |
| **Reenvio seguro** | Pontos e eventos são idempotentes (`ON CONFLICT`), então repetir uma gravação ambígua não duplica |
| **Banco como segunda barreira** | `CHECK`s recusam estado inválido mesmo que a aplicação erre (ex.: "por" maior que "de") |

### Identificador do evento

`eventId = "<listingKey>#<incarnation>#<versão>#<posição>"`

- Determinístico: reprocessar a mesma mudança gera o mesmo id, e o `ON CONFLICT` garante entrega única no outbox.
- `incarnation` (instante da 1ª observação) identifica a "geração" da oferta: se a linha for apagada e recriada, a
  versão recomeça em 1, mas os ids não colidem com os antigos.

## Estados e eventos emitidos

| Evento | Quando |
|---|---|
| `PriceChanged` | Oferta disponível com preço efetivo diferente do último notificado (inclui o primeiro preço) |
| `NewLowestPrice` | Preço efetivo cai abaixo do menor histórico (o primeiro piso não conta) |
| `AvailabilityChanged` | Disponível para indisponível ou o inverso |
| `OfferMatched` | O jogo foi vinculado ou trocado por decisão humana (traz `previousProductId`) |
