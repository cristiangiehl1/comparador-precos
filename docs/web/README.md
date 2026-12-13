# Front (Next.js)

Interface de comparação em `apps/web`: busca de jogos, página do jogo (ofertas e histórico em gráfico) e lojas.
**Nenhuma regra de negócio mora no front**: tudo o que aparece vem da API, validado pelo contrato.

```mermaid
flowchart LR
    B["Navegador"] -->|"HTML (SSR)"| N["Next.js (Server Components)"]
    B -->|"/api/v1/games…<br/>(só rotas públicas)"| N
    N -->|"fetch + zod"| A["API Fastify"]
    N -.->|"rewrite"| A
    A --> DB[("Postgres")]
    C["@comparador/api-contract<br/>(schemas zod)"] -.- N
    C -.- A
```

## Telas

| Rota | Conteúdo | Renderização |
|---|---|---|
| `/` | Busca e lista paginada (12 por página), estados de vazio, erro e carregamento | Servidor pré-carrega (TanStack Query + hidratação); o cliente assume a navegação |
| `/jogos/[slug]` | Ofertas (melhor preço em destaque), histórico em gráfico, dados estruturados `schema.org/Product` | Servidor (SEO); 404 real para slug inexistente |
| `/lojas` | Lojas com contagem de ofertas, disponíveis e vinculadas | Servidor, sob demanda |

## Decisões

| Tema | Decisão |
|---|---|
| Contrato | `packages/api-contract` (zod) é compartilhado com a API; o front valida **toda** resposta e trata fora-do-contrato como erro |
| Dados | TanStack Query na busca; Server Components nas páginas de conteúdo |
| Componentes | shadcn/ui (estilo new-york, copiados em `src/components/ui`) sobre Tailwind v4 |
| Gráfico | SVG em degrau gerado no servidor, sem biblioteca e sem JavaScript no cliente; tabela equivalente em `<details>` |
| Animação / 3D | Nenhuma: GSAP e three.js não foram adicionados (sem necessidade) |
| Rede do navegador | Só `/api/v1/games`, `/api/v1/games/*` e `/api/v1/stores`, encaminhadas pelo Next; **`/v1/admin` nunca é exposto** |
| Cabeçalhos | `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY` |
| Links para lojas | `target="_blank"` com `rel="noopener noreferrer nofollow sponsored"` |
| JSON-LD | Escapa `<` para nunca fechar a tag `<script>` |
| Rede do servidor | As chamadas SSR repassam `x-forwarded-for`, para o limite de taxa da API contar por visitante |
| Degradação | Se só o histórico falhar, a página mostra as ofertas e um aviso |
| SEO | `robots.txt` (bloqueia `/go/`, `/api/` e buscas), `sitemap.xml` dinâmico com os jogos e canonical na home |
| Acessibilidade | Link de pular para o conteúdo, `label` na busca, `caption` e `scope` nas tabelas, foco visível, `prefers-reduced-motion` |
| Testes | Lógica em módulos `.ts` testados com `node:test` (formatação, cliente da API, gráfico, SEO). Componentes `.tsx` não têm teste automatizado (o runner nativo não transforma JSX) |

## Configuração

| Variável | Padrão | Função |
|---|---|---|
| `API_URL` | `http://127.0.0.1:3333` | Endereço da API (servidor) |
| `SITE_URL` | `http://localhost:3000` | URL pública, para metadados e JSON-LD |

## Rodar

```bash
docker compose up -d
DATABASE_URL=postgres://comparador:comparador@127.0.0.1:5433/comparador node apps/api/src/main.ts
pnpm --filter @comparador/web dev     # http://localhost:3000
```

## Pendências

- Páginas de loja individuais, ordenação/filtros e imagens dos jogos (o catálogo ainda não tem imagens).
- Teste de componentes (renderização) e Lighthouse automatizado: **ainda não medidos**; o critério de aceite (Lighthouse > 90) segue em aberto.
- Tela de revisão administrativa (hoje só pela API).
- Os links de loja ainda não passam pelo redirecionamento de afiliado (Fase 5).
