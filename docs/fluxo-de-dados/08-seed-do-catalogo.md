# 8. Seed do catálogo

Como o catálogo de jogos recebe seus primeiros dados: a partir dos anúncios da **Meca dos Jogos** (uma das lojas
listadas no comparajogos.com.br).

[← Voltar ao índice](README.md)

```mermaid
flowchart LR
    S["scripts/seed-catalog.ts"] --> D["MecaDosJogosDiscoverer<br/>(sitemap, ~1.500 URLs)"]
    D --> F["Adapter da loja<br/>1 requisição/s, robots respeitado"]
    F --> O["ObservedOffer<br/>(título, GTIN)"]
    O --> G{"GTIN válido?<br/>(checksum, faixa global)"}
    G -- não --> X1["ignora (sem identidade confiável)"]
    G -- sim --> M{"Kit, pacote ou promo?"}
    M -- sim --> X2["ignora (não é um jogo)"]
    M -- não --> E{"GTIN já no catálogo?"}
    E -- sim --> X3["ignora (idempotente)"]
    E -- não --> P["Product<br/>id = slug + final do GTIN<br/>BASE ou EXPANSION"]
    P --> DB[("products, product_gtins")]
```

## Regras

| Regra | Motivo |
|---|---|
| Só entra anúncio com **GTIN válido** | Sem GTIN não há identidade confiável; título sozinho geraria duplicatas |
| O GTIN já existente no catálogo nunca cria outro jogo | Rodar de novo é seguro |
| `id` e `slug` levam os 6 últimos dígitos do GTIN | Dois jogos com o mesmo nome não colidem |
| Marcadores de expansão viram `EXPANSION`; kit, pacote, promo e kickstarter são ignorados | Evita tratar acessório ou combo como jogo base |
| 1 requisição por segundo, `User-Agent` identificado, `robots.txt` respeitado | Cortesia com a loja |

## Origem dos dados

Nome e GTIN vêm das páginas de produto da Meca dos Jogos. É um seed inicial e **provisório**: o nome é o da loja (pode
ter erros de grafia ou acento) e a lista cobre só o que essa loja vende. Antes de uso comercial, revisar os termos da
loja e considerar uma fonte própria ou licenciada (decisão de negócio em aberto no [roadmap](../ROADMAP.md)).

## Como rodar

```bash
docker compose up -d
DATABASE_URL=postgres://comparador:comparador@127.0.0.1:5433/comparador node scripts/seed-catalog.ts [--limit N]
```
