# 9. Afiliação e cliques

O link "Ver na loja" nunca aponta direto para a loja: passa por `/go/:offerId`, que decide o destino, aplica os
parâmetros de afiliado e registra o clique. Contexto `packages/affiliate` (supporting).

[← Voltar ao índice](README.md)

```mermaid
sequenceDiagram
    autonumber
    participant U as Navegador
    participant N as Next.js (/go/:offerId)
    participant A as API (rota /go)
    participant R as ResolveOfferRedirect
    participant DB as Postgres

    U->>N: GET /go/768ad3...
    N->>A: rewrite (X-Forwarded-For)
    A->>A: limite de taxa próprio (30/min por IP)
    A->>R: execute(offerId, ip, user-agent)
    R->>DB: SELECT da oferta por public_id
    alt oferta e loja conhecidas, host na lista
        R->>DB: INSERT affiliate_clicks (IP pseudonimizado)
        Note over R,DB: falha aqui NÃO impede o redirect
        R-->>A: URL da oferta + parâmetros da loja
        A-->>U: 302 Location (no-store, noindex)
    else desconhecida ou destino inválido
        A-->>U: 404 padronizado (nunca redireciona)
    end
```

## Garantias

| Garantia | Como |
|---|---|
| Sem *open redirect* | O destino vem **só** da URL guardada da oferta (id opaco `offers.public_id`); nenhum parâmetro do chamador entra |
| Destino válido | https, sem credenciais, sem porta, host **exato** da lista da loja; loja fora da lista fechada não redireciona |
| Preço intacto | O redirect só acrescenta parâmetros à URL; o preço exibido vem da coleta |
| Privacidade (LGPD) | O IP não é gravado: guarda-se `HMAC-SHA256(dia, IP)` com segredo; muda todo dia e não identifica ninguém entre dias |
| Disponibilidade | Erro ao gravar o clique é logado e ignorado: o usuário sempre chega à loja |
| Abuso | Limite de taxa específico do `/go` (padrão 30/min por IP) |
| Transparência | Aviso sob a tabela de ofertas e no rodapé; `rel="sponsored nofollow noopener noreferrer"` |

## Configuração (API)

| Variável | Função |
|---|---|
| `AFFILIATE_PARAMS` | JSON com parâmetros por loja, ex.: `{"mecadosjogos":{"params":{"utm_source":"comparador"}}}`. Lojas fora da lista fechada são recusadas |
| `CLICK_HASH_SECRET` | Segredo do HMAC (mín. 16). Sem ele, usa um aleatório por processo e os "únicos" não somam entre reinícios |
| `TRUST_PROXY` | IP/CIDR do proxy confiável (o Next). **Necessário** atrás do Next, senão todo clique tem o IP do próprio Next e o limite de taxa vira global |

## Medição

`GET /v1/admin/clicks?days=30` (com `x-api-key`): cliques e "únicos por dia" por loja e os 20 jogos mais clicados.

## Pendências

- A Meca dos Jogos não tem programa de afiliados conhecido: hoje só se acrescenta `utm_source`. Parâmetros reais
  (`partnerTag` da Amazon, Awin, Lomadee) entram quando houver contrato e a loja correspondente (Fase 6).
- Sem retenção dos cliques (expurgo/agregação diária) e sem detecção de bots.
- `offers.public_id` é `md5` da chave da oferta (24 hex): opaco, não secreto.
