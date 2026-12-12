# 6. Agendamento e resiliência

Objetivo: decidir **quando** cada alvo é coletado e garantir que o processo se comporte bem com falhas, vários workers e
desligamentos.

[← Voltar ao índice](README.md)

## Processo do worker

```mermaid
flowchart TD
    BOOT["main.ts"] --> CFG["loadConfig(env) com zod<br/>(erro legível, sem ecoar a senha)"]
    CFG --> POOL["createPgExecutor (pool pg)"]
    POOL --> MIG["runMigrations<br/>(com lock consultivo)"]
    MIG --> WIRE["Compõe repositórios, adapters,<br/>fetcher com throttle e casos de uso"]
    WIRE --> SCH["Scheduler"]
    SCH --> J1["job discovery<br/>a cada DISCOVERY_INTERVAL_MINUTES"]
    SCH --> J2["job crawl<br/>a cada CRAWL_INTERVAL_SECONDS"]
    SIG["SIGINT ou SIGTERM"] --> STOP["scheduler.stop()<br/>espera o ciclo em andamento"]
    STOP --> CLOSE["fecha o pool e descarrega o log"]
```

**Scheduler:** executa cada job **sem sobreposição** (a próxima execução só é agendada quando a atual termina) e um erro
numa tarefa é registrado em log sem derrubar o processo. A segurança com vários processos não vem do agendador, e sim
dos leases do banco.

### Configuração (variáveis de ambiente)

| Variável | Padrão | Função |
|---|---|---|
| `DATABASE_URL` | obrigatória | Conexão Postgres (`postgres://` ou `postgresql://`) |
| `LOG_LEVEL` | `info` | Nível do log (pino) |
| `CRAWL_INTERVAL_SECONDS` | 30 | Intervalo entre ciclos de coleta |
| `CRAWL_BATCH_SIZE` | 50 | Alvos reservados por ciclo (1 a 500) |
| `CRAWL_MAX_CYCLE_SECONDS` | 480 | Orçamento de tempo do ciclo; deve ser menor que o lease de 10 min |
| `DISCOVERY_INTERVAL_MINUTES` | 360 | Intervalo da sincronização do sitemap (máx. 10080; acima de ~24 dias o `setTimeout` estouraria) |
| `STORE_MIN_INTERVAL_MS` | 1000 | Intervalo mínimo entre requisições ao mesmo site (mínimo 250) |

## Prioridade e frequência

Cada alvo tem um *tier* que define o intervalo entre coletas bem-sucedidas:

| Tier | Intervalo | Uso |
|---|---|---|
| `HOT` | 30 min | Jogos muito consultados |
| `WARM` | 6 h | Demanda média |
| `COLD` | 24 h | Padrão de todo alvo novo |

Um jitter de ±10% espalha as coletas para não criar picos na loja. Hoje nada promove alvos para HOT/WARM por demanda
(decisão pendente no [roadmap](../ROADMAP.md)).

## Ciclo de vida do alvo

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: descoberto no sitemap (COLD, vence agora)
    ACTIVE --> ACTIVE: coleta ok, reagenda no intervalo do tier
    ACTIVE --> ACTIVE: falha, reagenda com backoff
    ACTIVE --> GONE: 3 respostas 404/410 SEGUIDAS (outro resultado zera a contagem)
    GONE --> ACTIVE: sitemap traz lastModified mais novo
    ACTIVE --> PAUSED: desligado manualmente
    PAUSED --> ACTIVE: reativado manualmente
```

- **ACTIVE:** elegível para coleta.
- **GONE:** não é mais reservado. Só volta se o sitemap informar um `lastModified` mais novo.
- **PAUSED:** desligado manualmente (a operação ainda não tem interface).

### Reagendamento

```mermaid
flowchart LR
    R["Resultado da coleta"] --> S{"Sucesso?"}
    S -- sim --> OK["próxima = agora + intervalo do tier ±10%<br/>erros consecutivos = 0"]
    S -- não --> BK["próxima = agora + backoff ±10%<br/>5 min, 10, 20, 40... teto de 24 h<br/>erros consecutivos + 1 (teto 30)"]
```

## Lease: reserva com dono

O alvo reservado fica "emprestado" a um worker por até 10 minutos. Cada reserva recebe um **`claim_token`** único.

```mermaid
sequenceDiagram
    autonumber
    participant A as Worker A
    participant B as Worker B
    participant DB as crawl_targets

    A->>DB: claimDue (token A, lease 10 min)
    DB-->>A: alvo X com claimToken A
    Note over A: coleta lenta... o lease vence
    B->>DB: claimDue
    DB-->>B: alvo X com claimToken B (lease expirado)
    A->>DB: save(X, token A)
    DB-->>A: 0 linhas (o token mudou) => false
    Note over A: descarta o resultado (leaseLost++)
    B->>DB: save(X, token B)
    DB-->>B: 1 linha => true
```

| Operação | Regra |
|---|---|
| `claimDue` | `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)`: dois workers nunca recebem o mesmo alvo; ordena por tier e vencimento |
| `save`, `markGone`, `release` | Só valem com o `claim_token` atual; devolvem `false` se o lease foi perdido |
| `markGone` | Também é recusado se o sitemap avançou o `lastModified` durante a coleta (GONE obsoleto); o alvo só é reagendado |
| `release` | Trava as linhas na mesma ordem do `upsertDiscovered` (sem deadlock) |
| `save` com `lastModified` avançado | Se o sitemap atualizou o alvo **durante** a coleta, o agendamento não é empurrado para 24 h (a mudança não espera) |
| Worker que morre | O lease expira sozinho e o alvo volta a ser elegível |

### Orçamento de tempo do ciclo

O lease cobre o **lote inteiro**, mas os alvos são processados em sequência. Para que os últimos alvos não rodem com
o lease vencido, o ciclo tem um orçamento (`CRAWL_MAX_CYCLE_SECONDS`, padrão 8 min). Ao estourar, o que sobrou é
**devolvido** (`release`) sem ser processado.

## Disjuntor por loja

Aplicado ao fim de cada ciclo sobre as falhas adiadas (`404/410` e `OTHER`; `403/429` nunca degradam). Com o circuito aberto,
nenhuma oferta é degradada e **nenhum alvo vira GONE** (loja que muda o esquema de URL ou bloqueia respondendo 404); os alvos só recuam com backoff:

```mermaid
flowchart TD
    A["Fim do ciclo: loja X"] --> B{"Alvos da loja X no ciclo >= 10?"}
    B -- não --> APPLY["Aplica fail(TRANSIENT)<br/>em cada falha adiada"]
    B -- sim --> C{"Taxa de falha > 30%?"}
    C -- não --> APPLY
    C -- sim --> OPEN["Circuito aberto:<br/>NÃO degrada nenhuma oferta;<br/>registra em summary.circuitOpen<br/>e loga erro"]
```

## Tolerância a falhas por componente

| Falha | Comportamento |
|---|---|
| Erro de persistência ao salvar um alvo | Contado em `internalErrors`; o ciclo segue com os demais |
| Matching lança erro depois do preço gravado | Reagenda como sucesso; o vínculo é refeito no próximo ciclo |
| Relay/publisher fora do ar | `summary.publishError`; eventos seguem pendentes no outbox |
| Evento que não decodifica | Quarentena (`dead_at`); não trava a fila |
| Evento que o broker sempre rejeita | O relay isola por evento; após 5 tentativas vai para quarentena. Indisponibilidade total do broker não conta tentativa |
| Relay perde o lease | Confirmar/devolver exige o `claim_token`; o zumbi não mexe no lease do novo dono |
| Socket do banco pendurado | Pool com `connectionTimeoutMillis` 10 s, `statement_timeout` 60 s e `idle_in_transaction_session_timeout` 120 s |
| Duas réplicas aplicam migrações ao mesmo tempo | Lock consultivo serializa; a segunda relê e encontra tudo aplicado |
| Sinal de encerramento no meio do ciclo | O agendador espera o ciclo terminar antes de fechar o pool |
| Configuração inválida | O processo sai com código 1 e mensagem legível, sem imprimir segredos |

## Cortesia com as lojas

| Controle | Detalhe |
|---|---|
| Identificação | `User-Agent` próprio |
| `robots.txt` | Respeitado (espelho embutido; pendência: buscar ao vivo) |
| Taxa | Uma requisição por vez por site, com intervalo mínimo configurável |
| Anti-bot | Nunca contornado: `403/429` viram `BLOCKED` e não derrubam ofertas |
| Pendências | `Retry-After`, `Crawl-delay`, `ETag`/`If-Modified-Since` |
