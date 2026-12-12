# 2. Coleta e extração

Objetivo: transformar **uma URL de produto** em uma `ObservedOffer` confiável, ou em uma falha classificada.

[← Voltar ao índice](README.md)

## Visão do ciclo de coleta

```mermaid
flowchart TD
    START(["RunCrawlCycle.execute(limit)"]) --> CL["claimDue(limit, lease 10 min)<br/>alvos ACTIVE vencidos,<br/>HOT > WARM > COLD"]
    CL --> LOOP{"Há alvo na fila?"}
    LOOP -- não --> PUB
    LOOP -- sim --> BUD{"Estourou o orçamento<br/>de tempo do ciclo?<br/>(padrão 8 min)"}
    BUD -- sim --> REL["release(restante)<br/>devolve sem processar"]
    REL --> PUB
    BUD -- não --> ONE["crawlOne(alvo)"]
    ONE --> LOOP
    PUB["Aplica falhas adiadas<br/>(disjuntor por loja)"] --> RELAY["Relay do outbox<br/>(até esvaziar, no máximo 100 rodadas)"]
    RELAY --> END(["CycleSummary"])
```

O ciclo devolve um resumo com contadores: `claimed`, `ok`, `fetchFailed`, `internalErrors`, `matched`, `needsReview`,
`eventsPublished`, `circuitOpen`, `leaseLost`, `released`, `gone`, `publishError`.

## Um alvo: `crawlOne`

```mermaid
flowchart TD
    A["Alvo reservado"] --> B{"Há adapter<br/>para a loja?"}
    B -- não --> B1["Loga e reagenda com backoff<br/>(configuração, não evidência<br/>sobre o produto)"]
    B -- sim --> C["adapter.fetchOffers(url)"]
    C -- "lançou erro" --> F["Falha de coleta<br/>(ver classificação abaixo)"]
    C -- "ok: ObservedOffer[]" --> D["RecordObservedOffer<br/>para cada oferta"]
    D -- "erro de persistência" --> E["internalErrors++<br/>reagenda como falha"]
    D -- ok --> M["MatchListing + vínculo<br/>(erro aqui NÃO é falha de coleta)"]
    M --> S["ok++<br/>reagenda como sucesso"]
```

> Se o **matching** falha depois do preço gravado, o alvo é reagendado como **sucesso**: o preço está salvo e o vínculo
> é refeito no próximo ciclo. Misturar os dois faria o backoff punir a loja por um problema interno.

## Classificação de falhas

Nem toda falha prova que o produto sumiu. A classificação evita derrubar ofertas por causa de bloqueio ou instabilidade.

```mermaid
flowchart TD
    E["Erro ao coletar"] --> K{"Que erro?"}
    K -- "HTTP 404 ou 410" --> G["GONE<br/>o produto sumiu"]
    K -- "HTTP 401, 403 ou 429" --> B["BLOCKED<br/>bloqueio ou limite de taxa"]
    K -- "5xx, timeout, rede,<br/>página ilegível" --> O["OTHER"]

    G --> G1["fail(NOT_FOUND): oferta fica<br/>indisponível imediatamente"]
    G1 --> G2{"consecutiveErrors + 1 >= 3?"}
    G2 -- sim --> G3["markGone: sai da fila<br/>(só volta se o sitemap mudar)"]
    G2 -- não --> R1["Reagenda com backoff"]

    B --> B1["NUNCA degrada a oferta"]
    B1 --> R1

    O --> O1["Adiada até o fim do ciclo"]
    O1 --> O2{"Disjuntor da loja<br/>aberto?"}
    O2 -- "sim (>= 10 amostras e<br/>> 30% falhando)" --> O3["Não degrada nada;<br/>loga e alerta"]
    O2 -- não --> O4["fail(TRANSIENT): só vira indisponível<br/>após 3 falhas seguidas"]
    O3 --> R1
    O4 --> R1
```

| Tipo | Efeito na oferta | Efeito no agendamento |
|---|---|---|
| `GONE` (404/410) | Indisponível na hora | Backoff; após 3 falhas seguidas, `GONE` |
| `BLOCKED` (401/403/429) | Nenhum | Backoff |
| `OTHER` | Só após 3 falhas seguidas **e** se o disjuntor estiver fechado | Backoff |
| Loja sem adapter | Nenhum | Backoff |

> **Por que o disjuntor existe:** com uma loja bloqueando o coletor, todas as ofertas dela falhariam juntas. Sem o
> disjuntor, em ~35 minutos todas virariam "indisponível" e o histórico ficaria poluído. Com ele, a falha em massa é
> tratada como problema de coleta, não como evidência de estoque.

## Camada de rede

Toda requisição passa por duas camadas, nesta ordem: `withThrottle` e depois `nodeFetcher`.

```mermaid
flowchart LR
    A["adapter / descoberta"] --> T["withThrottle<br/>fila por site<br/>intervalo mínimo entre requisições<br/>(STORE_MIN_INTERVAL_MS)"]
    T --> N["nodeFetcher"]
    N --> H["fetch com<br/>redirect manual"]
    H --> V{"Redirect?"}
    V -- "sim" --> W{"https, host permitido,<br/>no máximo 3 saltos?"}
    W -- sim --> H
    W -- não --> X["Erro: redirect não permitido"]
    V -- não --> L{"Corpo dentro do<br/>limite de 15 MiB?<br/>(content-length e stream)"}
    L -- não --> X2["Erro: corpo acima do limite"]
    L -- sim --> OK["{ status, body }"]
```

| Controle | Valor |
|---|---|
| `User-Agent` | Identificado (`ComparadorJogos/0.1`) |
| Cortesia | Uma requisição por vez por site, com intervalo mínimo (padrão 1 s); `www.` e o apex contam como o mesmo site |
| Timeout | 20 s por requisição |
| Redirects | Manuais, no máximo 3, só `https` e só para hosts permitidos |
| Corpo | No máximo 15 MiB, verificado pelo `content-length` e durante a leitura do stream |
| Anti-bot | **Não é contornado.** Bloqueio vira falha `BLOCKED`, sem tentativa de burla |

*Pendências:* honrar `Retry-After`, `Crawl-delay` e `ETag`/`If-Modified-Since`.

## Adapter da Meca dos Jogos

```mermaid
sequenceDiagram
    autonumber
    participant C as RunCrawlCycle
    participant A as MecaDosJogosAdapter
    participant U as assertProductUrl
    participant F as Fetcher
    participant P as parseProductPage
    participant L as Loja

    C->>A: fetchOffers({ url })
    A->>U: valida a URL (mesmo validador da descoberta)
    U-->>A: fetchUrl canônica ou StoreFetchError
    A->>F: GET fetchUrl
    F->>L: requisição
    L-->>F: HTTP + bytes (ISO-8859-1)
    alt status diferente de 200
        A-->>C: StoreFetchError(httpStatus)
    else 200
        A->>A: decodifica como windows-1252
        A->>P: parseProductPage(html)
        alt página ambígua ou inválida
            P-->>A: OfferParseError
            A-->>C: erro (falha fechada)
        else ok
            P-->>A: ObservedOffer
            A-->>C: [ObservedOffer]
        end
    end
```

### O que o parser extrai

A loja usa a plataforma iSet, que publica **microdata schema.org**. O parser trabalha dentro de **um único** bloco
`[itemscope][itemtype$="schema.org/Product"]`.

```mermaid
flowchart TD
    H["HTML decodificado"] --> B{"Exatamente um bloco<br/>schema.org/Product?"}
    B -- não --> ERR["OfferParseError"]
    B -- sim --> P{"Um único<br/>itemprop=price<br/>não ambíguo?"}
    P -- não --> ERR
    P -- sim --> Z{"Preço maior que zero?"}
    Z -- não --> ERR
    Z -- sim --> CU{"priceCurrency<br/>ausente ou BRL?"}
    CU -- não --> ERR
    CU -- sim --> AV{"Disponibilidade<br/>presente?"}
    AV -- não --> ERR
    AV -- sim --> OPT["Campos opcionais:<br/>preço 'de', preço no Pix, GTIN, título"]
    OPT --> OUT["ObservedOffer"]
```

| Campo | Origem (seletor) | Regra |
|---|---|---|
| `priceTo` ("por") | `meta[itemprop="price"]` | Obrigatório, estrito, maior que zero |
| `priceFrom` ("de") | `[data-element="list-price"]` | Opcional; ausente ou ilegível vira igual ao "por" |
| `pixPrice` | `[data-element="sale-price"]` (texto "R$ x,xx Pix") | Opcional; ausente, ilegível ou maior que o "por" é descartado |
| `available` | `[itemprop="availability"]` | `true` só se o `href` terminar em `/InStock` |
| `gtin` | `meta[itemprop="gtin"]` | Mantido só se tiver de 8 a 14 dígitos |
| `title` | `h1[itemprop="name"]` | Truncado em 300 caracteres |
| `sourceSku` | `#produto_cod_ref` | Código do produto na loja (opcional) |
| `condition` | `[itemprop="itemCondition"]` | `USED` se for condição usada; senão `NEW` |
| `observedAt` | Relógio injetado (`Clock`) | Momento da leitura |

**Falhar fechado:** blocos duplicados, preços divergentes, zero, texto ilegível e moeda diferente de BRL viram erro.
Nunca se grava um preço "mais ou menos".

### Conversão de dinheiro

`parseBRL` aceita só o formato brasileiro estrito (`R$ 1.234,56`, `29,10`, `29`) e converte para **centavos
inteiros** sem usar `float`. Valores acima de R$ 10 milhões (teto de sanidade) e zeros à esquerda são rejeitados.

## Da oferta observada ao pricing (ACL)

O `RunCrawlCycle` traduz a `ObservedOffer` (modelo da ingestão) para um registro de primitivos antes de falar com o
pricing:

```mermaid
flowchart LR
    O["ObservedOffer<br/>(Money, Date, GTIN...)"] --> T["toRecordInput"]
    T --> R["RecordObservedOfferInput<br/>storeId, url, priceFromCents,<br/>priceToCents, pixPriceCents,<br/>available, observedAt"]
    R --> P["RecordObservedOffer<br/>(contexto pricing)"]
```

O pricing **não importa** nada da ingestão: os contextos se falam por primitivos e eventos.
