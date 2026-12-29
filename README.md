# Balcão

Central de chamados (Express + Prisma + PostgreSQL + worker de triagem em segundo plano + React/Vite), equipada com harness completo para desenvolvimento paralelo por agentes em múltiplas worktrees.

## Como rodar

### Pré-requisitos
- **Node.js LTS** (22 ou superior)
- **Docker** com `docker compose`
- **Git** (Linux ou macOS; no Windows, use WSL)

### Comandos principais

| Ação | Comando |
|---|---|
| Subir ambiente completo (clone limpo ou re-subida) | `npm run up` |
| Derrubar ambiente desta cópia | `npm run down` |
| Rodar todos os gates (G1–G12) | `npm run gates` |

### O que `npm run up` faz e informa
A partir de um clone limpo (ou de uma nova `git worktree`), `npm run up` executa tudo sem nenhum passo manual extra:
1. Ativa o Git hook `.githooks/pre-commit` via `git config core.hooksPath .githooks`.
2. Instala dependências com `npm ci` (respeitando os `package-lock.json` da raiz, `api/` e `web/`).
3. Aloca portas livres e sobe um container PostgreSQL dedicado à cópia (`docker compose -p balcao-<id>`).
4. Gera o Prisma Client, aplica as migrations (`prisma migrate deploy`) e executa a seed idempotente.
5. Inicia **API**, **worker de triagem** (processo separado, IA em modo `fake` por padrão) e **front** (Vite), aguardando os healthchecks.

Ao terminar, exibe no terminal os dados específicos daquela cópia:
- **API:** `http://localhost:<porta-api>`
- **Front:** `http://localhost:<porta-front>`
- **Banco:** `postgresql://balcao:balcao@localhost:<porta-db>/balcao_<id>`
- **Anexos:** `<caminho-da-copia>/.balcao/uploads`

Rodar `npm run up` novamente sem derrubar antes funciona de forma idempotente, sem duplicar a seed nem falhar. Rodar `npm run down` encerra apenas API, worker, front e container Postgres daquela cópia, sem afetar outras worktrees em execução.

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

## Gates

Um único comando (`npm run gates`) executa todas as verificações em paralelo sem parar na primeira falha, imprime uma linha por violação (`<ID> <arquivo>` ou `<ID> <package.json> <dependência>`) e retorna código diferente de zero se qualquer regra falhar.

| Regra | Descrição | Ferramenta |
|---|---|---|
| **G1** | Zero erro de tipo em `api/` e `web/` | `tsc --noEmit` |
| **G2** | Lint sem erros nem warnings (incl. variável/import sem uso e `any` explícito) | ESLint (`eslint.config.mjs`, `--max-warnings=0`) |
| **G3** | Testes unitários da API (`api/src/**/*.test.ts`) passam sem banco | Vitest |
| **G4** | `api/src/http/` não importa `@prisma/client` nem `api/src/repositories/` | `dependency-cruiser` + AST TS (`gates/check-ast.mjs`) |
| **G5** | `process.env` só em `api/src/config/`; `import.meta.env` só em `web/src/config/` | AST TS (`gates/check-ast.mjs`) |
| **G6** | `api/src/services/` não importa `express`, `multer` nem `api/src/http/` (incl. `import type`) | `dependency-cruiser` (`tsPreCompilationDeps: true`) + AST TS |
| **G7** | `openai` só é importado em `api/src/integrations/` | `dependency-cruiser` + AST TS |
| **G8** | `web/` não importa arquivos de `api/` (incl. `import type`) | `dependency-cruiser` + AST TS |
| **G9** | Zero imports circulares em `api/src/` e `web/src/` | `dependency-cruiser` (`circular: true`) |
| **G10** | Zero arquivos, exports (incl. tipos) ou dependências sem uso em `api/` e `web/` | Knip (`gates/knip.api.json`, `gates/knip.web.json`) |
| **G11** *(própria)* | `api/src/domain/` é núcleo puro: não importa outras camadas (`http`, `services`, `repositories`, `integrations`, `jobs`, `config`) nem `express`, `multer`, `@prisma/client` ou `openai` | `dependency-cruiser` (`tsPreCompilationDeps: true`) + AST TS |
| **G12** *(própria)* | Proíbe literais com endereços locais fixos (`localhost:4000`, `localhost:5173`, `127.0.0.1:4000/5173`, `/tmp/balcao`) em `api/src/` e `web/src/` fora de `config/` e arquivos `.test.ts` | AST TS (`gates/check-ast.mjs`) |

### Como aplicar os exemplos de violação das regras próprias

Os exemplos ficam versionados em `gates/exemplos/` com extensão `.modelo` (para não afetarem a `main`).

**Regra G11 (pureza de `api/src/domain/`):**
```bash
cp gates/exemplos/G11/violacao-g11.ts.modelo api/src/domain/violacao-g11.ts
npm run gates
rm api/src/domain/violacao-g11.ts
```
Saída esperada: `npm run gates` falha (código `1`) listando `G11 api/src/domain/violacao-g11.ts`.

**Regra G12 (endereços locais hardcoded fora de `config/`):**
```bash
cp gates/exemplos/G12/violacao-g12.ts.modelo web/src/violacao-g12.ts
npm run gates
rm web/src/violacao-g12.ts
```
Saída esperada: `npm run gates` falha (código `1`) listando `G12 web/src/violacao-g12.ts`.

### Hook de pré-commit e kit-gates
- **Hook `.githooks/pre-commit`:** ativado automaticamente pelo `npm run up`, executa verificação de tipos (`tsc --noEmit` em `api/` e `web/`) e lint (`eslint --max-warnings=0`) antes de cada commit.
- **Kit de validação dos gates:** com `git status` limpo, rode `bash kit-gates/verificar.sh . "npm run gates"`.

## Decisões

### 1. Como as cópias (worktrees) foram isoladas
- **Identificação por diretório:** `scripts/up.mjs` gera um ID determinístico (`sha256` do `realpath` da cópia) e persiste o estado local em `.balcao/state.json` (ignorado no `.gitignore`).
- **Banco e container isolados:** `docker-compose.yml` foi parametrizado (`DB_PORT`, `POSTGRES_DB`, `healthcheck`) e sobe com projeto exclusivo (`docker compose -p balcao-<id>`), garantindo banco e volume separados por cópia e permitindo que `npm run down` derrube apenas o Postgres daquela cópia.
- **Portas dinâmicas, CORS, front, worker e anexos:** portas livres são alocadas via bind TCP em Node.js; a API recebe `PORT`, `DATABASE_URL`, `UPLOAD_DIR` (`<copia>/.balcao/uploads`) e `CORS_ORIGIN` via `api/src/config/env.ts`; o front recebe `VITE_API_URL` via `web/src/config/env.ts` e `VITE_PORT` no `web/vite.config.ts`; o worker roda como processo desacoplado conectado ao banco da cópia.
- **Seed idempotente e lockfiles intactos:** `api/prisma/seed.ts` usa `upsert` nas 3 contas e cria os chamados de exemplo apenas se o banco estiver vazio para o cliente; `scripts/up.mjs` instala dependências com `npm ci` e cache de hash do `package-lock.json`.

### 2. Como as violações existentes no legado foram corrigidas
A primeira execução de `npm run gates` acusou **46 violações** no legado (G2, G4, G5, G6, G7, G8, G9 e G10). Todas foram corrigidas sem supressões e preservando 100% do contrato HTTP (validado pela suíte `blackbox/`):
- **G4:** criados `health-repository.ts`/`health-service.ts` e `stats-repository.ts`/`stats-service.ts`, além de `authService.getMe` e instâncias padrão nos serviços; nenhuma rota em `api/src/http/` importa `@prisma/client` ou `repositories/`.
- **G5:** leituras de `process.env` e `import.meta.env` centralizadas em `api/src/config/env.ts` e `web/src/config/env.ts`.
- **G6:** criado `DomainError` em `api/src/domain/errors.ts` e DTO `UploadedFile` em `api/src/domain/ticket.ts`; `AttachmentService`, `TicketService` e seus testes unitários foram desacoplados de `Express.Request` e `HttpError`.
- **G7:** sugestão de resposta movida da rota `routes/tickets.ts` para `ticketService.suggestReply` usando `api/src/integrations/ai-client.ts`.
- **G8:** tipos compartilhados duplicados localmente em `web/src/types/ticket.ts`, eliminando imports de `web/` para `api/`.
- **G9:** `formatTicketRef` movido para `api/src/domain/ticket.ts`, eliminando o ciclo entre `ticket-service.ts` e `notification-service.ts`.
- **G1/G2:** removidos todos os `any` explícitos e variáveis não usadas; usuário autenticado no Express tipado via `WeakMap` em `api/src/http/middlewares/auth.ts`.
- **G10:** removido arquivo morto `api/src/utils/legacy-sla.ts`, removidas dependências sem uso (`lodash` em `api/`, `axios` em `web/`) e limpos exports internos não utilizados.

### 3. O que mudou na documentação para agentes
- O `CLAUDE.md` anterior tinha mais de 110 linhas com informações falsas e contraproducentes: citava pastas inexistentes (`api/src/controllers/`, `api/src/middlewares/`, `api/tests/`, `web/src/store/`), mandava rodar `npm run migrate` (inexistente), afirmava que o front usava `axios`, se contradizia sobre onde colocar testes e incentivava `any`, `kill -9` e `docker compose down -v`.
- O `CLAUDE.md` foi substituído por um redirecionamento curto para `AGENTS.md`.
- Foi criado um `AGENTS.md` enxuto na raiz (≤ 60 linhas) funcionando como índice verificado (comandos reais, contas da seed, resumo das regras de camada e links de *progressive disclosure* para `docs/arquitetura.md`, `docs/gates.md` e `docs/incidentes.md`).

## Registro de incidentes

Os erros reais encontrados durante o trabalho com agentes e as mudanças correspondentes no harness estão documentados em [docs/incidentes.md](docs/incidentes.md).
