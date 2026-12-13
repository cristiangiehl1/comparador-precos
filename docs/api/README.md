# API (Fastify)

Leitura de jogos, ofertas e histórico de preço, mais as rotas administrativas da fila de revisão. Código em
`apps/api`. A API **só adapta e valida**: schemas zod, consultas de leitura e chamadas aos pacotes; nenhuma regra de
negócio mora nas rotas.

- Documentação interativa (Swagger UI): `GET /docs` · contrato OpenAPI: `GET /docs/json`
- Todas as respostas de erro seguem `{ "error": { "code", "message", "details?" } }`

```mermaid
flowchart LR
    C["Cliente (Next.js)"] -->|HTTP| R["Rotas Fastify<br/>(zod valida entrada e saída)"]
    R --> RM["ReadModel<br/>(SQL de leitura)"]
    R --> REV["ReviewRepository<br/>(matching)"]
    R --> CAT["ProductRepository<br/>(catalog)"]
    RM --> DB[("Postgres")]
    REV --> DB
    CAT --> DB
    W["Worker"] -->|escreve ofertas e preços| DB
```

## Rotas

| Método e caminho | Acesso | Descrição |
|---|---|---|
| `GET /health` | público | Verificação de saúde (fora do limite de taxa) |
| `GET /v1/games?q=&limit=&offset=` | público | Busca por relevância ou lista alfabética, com o menor preço efetivo disponível |
| `GET /v1/games/:slug` | público | Jogo, GTINs e ofertas (disponíveis primeiro, do menor para o maior preço efetivo) |
| `GET /v1/games/:slug/price-history?days=` | público | Séries de mudanças de preço por loja (1 a 1825 dias, padrão 365) |
| `GET /v1/stores` | público | Lojas com contagem de ofertas, disponíveis e vinculadas |
| `GET /go/:offerId` | público | Redireciona (302) para a loja com a política de afiliado; limite de taxa próprio |
| `GET /v1/admin/clicks?days=` | `x-api-key` | Cliques pseudonimizados por loja e por jogo |
| `GET /v1/admin/reviews?limit=` | `x-api-key` | Anúncios aguardando decisão humana |
| `POST /v1/admin/reviews/decision` | `x-api-key` | Aprova (com o jogo) ou rejeita um anúncio |

Preço efetivo = menor entre o preço "por" e o Pix (mesma regra do domínio de preços). Valores em **centavos**.

## Decisões

| Tema | Decisão |
|---|---|
| Validação | zod (`@fastify/type-provider-zod`) em entrada **e** saída: resposta que não casa com o schema vira 500, não vaza |
| Paginação | `limit` (máx. 50) e `offset`; a resposta traz `total` |
| Cache | `Cache-Control: public, max-age=60` nas rotas públicas; `no-store` nas administrativas |
| Limite de taxa | `RATE_LIMIT_PER_MINUTE` por IP (padrão 120); resposta 429 no formato padrão |
| Administração | Sem `ADMIN_API_KEY` as rotas ficam desativadas (503). Com a chave, comparação em tempo constante |
| Erros internos | Resposta genérica `INTERNAL_ERROR`; o detalhe só vai para o log |
| Corpo | Limite de 16 KiB |
| Histórico | A janela inclui o último preço **anterior** a ela (levado ao início): preço que não mudou continua aparecendo. Máx. 1000 pontos por oferta (`truncated` avisa) |
| Busca | Full-text com prefixo ("cata" acha "Catan"); página calculada antes do melhor preço por jogo (custo ~ página) |
| IP real | `TRUST_PROXY` com o IP do Next: sem isso, todo tráfego do site conta como um só IP no limite de taxa |
| Entrada inválida | Rejeitada no schema (loja e URL http/https sem credenciais) e, no domínio, `RangeError` vira 400 `INVALID_INPUT` |
| Migrações | Só o worker migra o esquema; a API assume as tabelas existentes |

## Configuração

| Variável | Padrão | Função |
|---|---|---|
| `DATABASE_URL` | obrigatória | Conexão Postgres |
| `PORT` | 3333 | Porta |
| `HOST` | `127.0.0.1` | Interface (só localhost por padrão) |
| `ADMIN_API_KEY` | vazia | Habilita as rotas administrativas (mín. 16 caracteres) |
| `RATE_LIMIT_PER_MINUTE` | 120 | Requisições por minuto por IP |
| `LOG_LEVEL` | `info` | Nível do log |

## Rodar

```bash
docker compose up -d
DATABASE_URL=postgres://comparador:comparador@127.0.0.1:5433/comparador node apps/api/src/main.ts
# http://127.0.0.1:3333/docs
```

## Pendências

- Os read models consultam as tabelas de escrita diretamente; "melhores ofertas por jogo" alimentado pelo outbox
  (tabela própria) fica para quando o volume exigir.
- Autenticação é uma chave estática; trocar por provedor de identidade antes de ter usuários finais.
- ETag/`If-None-Match` e cache compartilhado (CDN) ainda não existem.
