# 1. Descoberta de URLs

Objetivo: saber **quais produtos** a loja tem, sem baixar nenhuma página de produto. A fonte é o sitemap.

[← Voltar ao índice](README.md)

## Fluxo

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler
    participant SD as syncDiscovery
    participant D as MecaDosJogosDiscoverer
    participant F as Fetcher (throttle + nodeFetcher)
    participant L as Loja
    participant R as CrawlTargetRepository
    participant DB as PostgreSQL

    S->>SD: dispara (a cada DISCOVERY_INTERVAL_MINUTES)
    SD->>D: discoverProductUrls()
    D->>F: GET sitemap.xml (índice)
    F->>L: requisição identificada (User-Agent)
    L-->>F: XML do índice
    F-->>D: corpo (limite 8 MB)
    Note over D: mantém só os filhos<br/>"/sitemap.products*" do próprio host<br/>(no máximo 50)
    loop cada sitemap de produtos
        D->>F: GET sitemap filho
        F->>L: requisição
        L-->>F: XML com até milhares de URLs
        alt falhou ou XML inválido
            D->>D: registra em errors e segue
        else ok
            D->>D: parse SAX (uma passada)
            loop cada URL
                D->>D: assertProductUrl(url)
                alt aceita
                    D->>D: dedupe por URL canônica
                else rejeitada
                    D->>D: rejected++
                end
            end
        end
    end
    D-->>SD: DiscoveryResult(products, errors, rejected, truncated)
    SD->>R: upsertDiscovered(produtos)
    R->>DB: INSERT ... unnest ... ON CONFLICT (lotes de 2000)
    DB-->>R: inserted / advanced
    R-->>SD: contagens
    SD-->>S: SyncSummary
```

## Validação de cada URL (`assertProductUrl`)

Todas as URLs do sitemap passam por **um único validador**. O mesmo validador protege o adapter de coleta, então não
há caminho que busque uma URL não validada.

```mermaid
flowchart TD
    A["URL bruta do sitemap"] --> B{"Mais de 2048<br/>caracteres?"}
    B -- sim --> X["Rejeita<br/>(evita regex quadrático)"]
    B -- não --> C{"URL válida?<br/>protocolo https?"}
    C -- não --> X
    C -- sim --> D{"Host permitido?<br/>(www.mecadosjogos.com.br<br/>ou o apex)"}
    D -- não --> X
    D -- sim --> E{"Sem porta explícita<br/>e sem credenciais?"}
    E -- não --> X
    E -- sim --> F["Monta a URL de busca:<br/>https://www... + caminho<br/>(sem query nem fragmento)"]
    F --> G{"robots.txt permite<br/>o caminho?"}
    G -- não --> X
    G -- sim --> H{"Caminho é de produto?<br/>/slug-pNNN"}
    H -- não --> X
    H -- sim --> OK["Aceita:<br/>fetchUrl + URL canônica"]
```

**Detalhes importantes**

- O `robots.txt` é um **espelho estático embutido** (`robots.ts`), avaliado no estilo RFC 9309: a regra mais longa vence,
  `Allow` vence empate, `*` e `$`, sem diferenciar maiúsculas. Ele é checado na URL que **realmente será buscada** (sem
  query), não na do sitemap. *Pendência:* buscar o `robots.txt` ao vivo, com cache.
- A forma de produto é `^/[a-z0-9-]+-p\d+$`. Qualquer outra coisa (categorias, carrinho, busca) é rejeitada.
- Redirecionamentos e `Location` não ampliam o escopo: o fetcher só segue para hosts permitidos (ver
  [Coleta](02-coleta-e-extracao.md#camada-de-rede)).

## Parser de sitemap (`parse-sitemap.ts`)

| Proteção | Motivo |
|---|---|
| Leitura SAX em **uma passada** (htmlparser2) | O parser em árvore era super-linear (89 s para 200 mil URLs) |
| Profundidade máxima de 10 | XML hostil aninhado causava custo quadrático |
| Tag fechada pelo fim do arquivo é descartada | Sitemap truncado geraria URL cortada (`...-p12` em vez de `...-p123`) |
| Limites: 1.000 sitemaps filhos, 200.000 URLs por arquivo | Teto de sanidade |

## Resultado e limites (`DiscoveryResult`)

| Campo | Significado |
|---|---|
| `products` | URLs aceitas, já deduplicadas pela forma canônica (com `lastModified` do sitemap) |
| `errors` | Falhas por sitemap filho; um filho quebrado **não** invalida os demais |
| `rejected` | URLs descartadas pelo validador. Se **todas** forem rejeitadas, vira erro ("o formato do sitemap mudou?") |
| `truncated` | `true` se atingiu `maxUrls` (padrão 50.000): a lista pode estar incompleta |

> **Regra de ouro:** a descoberta **nunca remove** alvos. Se a loja truncou o sitemap ou o formato mudou, a ausência
> de um produto na lista não prova que ele sumiu. Produtos descontinuados saem por outro caminho: o `404/410` repetido
> na coleta marca o alvo como `GONE` ([Agendamento](06-agendamento-e-resiliencia.md#ciclo-de-vida-do-alvo)).

## Sincronização (`upsertDiscovered`)

```mermaid
flowchart LR
    P["Produtos descobertos"] --> G["Agrupa por loja<br/>e deduplica URL<br/>(vale o lastModified mais novo)"]
    G --> O["Ordena por URL<br/>(mesma ordem em todo sync:<br/>sem deadlock)"]
    O --> C["Lotes de 2000"]
    C --> Q["INSERT ... SELECT unnest(...)<br/>ON CONFLICT (store_id, url)"]
    Q --> N{"Alvo já existe?"}
    N -- não --> I["Insere como COLD,<br/>vence agora"]
    N -- sim --> M{"lastModified novo<br/>é mais recente?"}
    M -- sim --> A["Atualiza lastModified,<br/>antecipa next_run_at,<br/>reativa se estava GONE"]
    M -- não --> K["Não faz nada"]
```

O retorno diferencia `inserted` (linha nova, `xmax = 0`) de `advanced` (existente e antecipada).
