# 4. Casamento oferta ↔ jogo (matching)

Objetivo: decidir **a que jogo** um anúncio pertence. É o ponto mais sensível do produto: errar aqui mostra o preço
do jogo errado ao usuário (jogo base × expansão × kit × outra edição).

[← Voltar ao índice](README.md)

> **Princípio:** só se vincula automaticamente com **evidência forte** (mapeamento manual ou GTIN único sem conflito
> de título). Semelhança de nome **apenas sugere** candidatos para revisão humana. Na dúvida, não vincula.

## Árvore de decisão (`MatchListing`)

```mermaid
flowchart TD
    A["ListingToMatch<br/>storeId, url, título, gtin"] --> M{"Mapeamento manual<br/>para esta loja + URL canônica?"}
    M -- "erro de URL/loja inválida" --> INV["unmatched<br/>INVALID_LISTING"]
    M -- "falha de infraestrutura" --> THROW["propaga o erro<br/>(nunca vira 'sem mapeamento')"]
    M -- sim --> MAN["matched<br/>método MANUAL, confiança 1"]
    M -- não --> G{"GTIN válido?"}

    G -- sim --> H{"Quantos jogos têm<br/>esse GTIN no catálogo?"}
    H -- "2 ou mais" --> AMB["needs_review<br/>AMBIGUOUS_GTIN"]
    H -- "exatamente 1" --> T{"O título contradiz o jogo?<br/>(marcador de variante diferente<br/>ou nenhuma palavra em comum)"}
    T -- sim --> CONF["needs_review<br/>GTIN_TITLE_CONFLICT"]
    T -- não --> GT["matched<br/>método GTIN, confiança 0,95"]
    H -- "nenhum" --> N
    G -- não --> N["Busca por nome no catálogo<br/>(até 50 candidatos)"]

    N --> S{"Algum candidato com<br/>similaridade >= 0,6?"}
    S -- sim --> NS["needs_review<br/>NAME_SIMILARITY<br/>(até 5 candidatos, com score)"]
    S -- não --> U["unmatched<br/>UNKNOWN_GTIN ou NO_GTIN"]
```

### Resultado (`MatchResult`)

| Tipo | Motivos | O que o worker faz |
|---|---|---|
| `matched` | `MANUAL` (confiança 1), `GTIN` (0,95) | Chama `AssignProductToOffer` |
| `needs_review` | `AMBIGUOUS_GTIN`, `GTIN_TITLE_CONFLICT`, `NAME_SIMILARITY` | Envia à fila de revisão, com candidatos e score |
| `unmatched` | `INVALID_LISTING`, `UNKNOWN_GTIN`, `NO_GTIN` | Envia à fila de revisão |

O resultado é **auditável**: carrega a evidência (o GTIN usado), os candidatos e se a lista foi truncada.

## GTIN: validação rigorosa

`Gtin.parse` aceita texto ou número e normaliza tudo para **GTIN-14**. Rejeita:

| Rejeitado | Motivo |
|---|---|
| Tamanho diferente de 8, 12, 13 ou 14 | Não é GTIN |
| Dígito verificador errado (checksum GS1) | Erro de digitação ou código inventado |
| 2 dígitos distintos ou menos (`0000...`, `1212...`) | "Sem código" preenchido pela loja |
| Sequências falsas (`0123456789`, `1234567890`...) | Código de teste |
| Prefixos não globais (`02`, `04`, `2xx`, `97x`, `99x`) | Uso interno da loja, cupons, livros e publicações |
| `number` que perdeu o zero à esquerda | Recompõe para o menor tamanho GTIN válido antes de validar |

## Similaridade de título

```mermaid
flowchart LR
    T["Título da loja"] --> NZ["normalizeTitle<br/>remove ruído nas bordas<br/>('jogo de tabuleiro', 'pronta entrega'),<br/>marcas só como segmento inteiro,<br/>acentos e caixa"]
    NZ --> AN["analyzeTitle<br/>tokens + marcadores de variante<br/>(expansão, kit, deluxe, sleeves...)"]
    AN --> SIM["similaridade Jaccard<br/>(limitada a 0,5 se as<br/>variantes diferirem)"]
```

- **Marcadores de variante:** `expansão`, `kit`, `combo`, `deluxe`, `playmat`, `sleeves`, `organizador`... Se um lado
  tem o marcador e o outro não, a similaridade é limitada a 0,5, abaixo do limiar de revisão (0,6).
- **Ordinais e romanos:** `II`, `segunda`, `2ª`, `2nd` viram `2`; `edition` vira `edicao`.
- **Truncamento:** títulos são limitados a 1.000 caracteres antes de qualquer processamento.

## O que acontece depois da decisão

```mermaid
sequenceDiagram
    participant W as RunCrawlCycle
    participant M as MatchListing
    participant A as AssignProductToOffer
    participant O as Offer
    participant Q as Fila de revisão

    W->>M: execute(listing)
    alt matched
        W->>A: execute(productId)
        A->>O: assignProduct(productId)
        alt sem vínculo prévio ou mesmo jogo
            O-->>A: ok (OfferMatched se mudou)
        else outro jogo já vinculado
            O-->>A: ProductConflictError
            A-->>W: erro
            W->>Q: needs_review (GTIN_TITLE_CONFLICT)
        end
    else needs_review ou unmatched
        W->>Q: enqueue(item)
    end
```

> Um vínculo existente **nunca é sobrescrito** por um casamento automático. Se o GTIN passou a apontar para outro
> jogo, a divergência vai para revisão.

## Limitações conhecidas

- O catálogo (`packages/catalog`, tabelas `products` e `product_gtins`) e a fila de revisão (`review_items`) já são
  persistentes, mas **ainda não há como cadastrar jogos** (seed/importação, Fase 2 do [roadmap](../ROADMAP.md)): com o
  catálogo vazio, toda oferta vai para a fila de revisão.
- A busca por título no Postgres usa full-text `simple` com OR entre tokens e `ts_rank` (sem peso de raridade, que o
  índice em memória tinha); quem decide a aceitação continua sendo `titleSimilarity`.
- Aprovar uma revisão grava o mapeamento manual e marca `APPROVED` na mesma transação; item decidido **não é reaberto**
  por reprocessamento. A cada ciclo, o worker aplica as aprovações ainda não aplicadas (`applyReviewDecisions`): vincula a
  oferta com `override` e marca `applied_at`; se a oferta ainda não existe, tenta de novo no ciclo seguinte.
- O guarda GTIN × título exige marcador de variante divergente ou zero palavras em comum: uma expansão sem a palavra
  "expansão" no título (ex.: "Catan Cidades e Cavaleiros") pode ser vinculada ao jogo base se o GTIN for o mesmo.
