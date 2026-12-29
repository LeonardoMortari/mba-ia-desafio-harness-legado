# Arquitetura e Isolamento Multi-Worktree

## Camadas da API (`api/src/`)

O fluxo de dependências da API segue uma direção estrita de fora para dentro:

```text
api/src/http/  ──▶  api/src/services/  ──▶  api/src/repositories/  ──▶  @prisma/client
     │                     │                         │
     └─────────────────────┴─────────────────────────┴──▶ api/src/domain/ (núcleo puro)
                           │
                           └──▶ api/src/integrations/ (openai isolado)
```

- **`api/src/domain/`**: tipos de domínio (`ticket.ts`) e erros de negócio (`errors.ts`, `DomainError`). Não importa Express, Multer, Prisma, OpenAI nem outras camadas (**G11**).
- **`api/src/config/`**: único ponto autorizado a ler `process.env` na API (**G5**). Valida e fornece defaults seguros em `env.ts` (inclusive para testes unitários sem banco).
- **`api/src/repositories/`**: encapsula Prisma (`prisma.ts`, `ticket-repository.ts`, `reply-repository.ts`, `attachment-repository.ts`, `user-repository.ts`, `health-repository.ts`, `stats-repository.ts`).
- **`api/src/services/`**: regras de negócio independentes de HTTP/Express/Multer (**G6**). Recebem DTOs de domínio (`CurrentUser`, `UploadedFile`) e lançam `DomainError`.
- **`api/src/http/`**: rotas, middlewares e mapeamento de `DomainError`/`HttpError` para status JSON. Nunca importa `@prisma/client` nem `api/src/repositories/` (**G4**).
- **`api/src/integrations/`**: único lugar autorizado a importar `openai` (**G7**). Roda em modo `fake` por padrão (`AI_MODE=fake`).
- **`api/src/jobs/triage-worker.ts`**: processo separado da API que faz polling de chamados `pending` e chama `classifyTicket`.

## Front-end (`web/src/`)

- **`web/src/config/env.ts`**: único ponto autorizado a ler `import.meta.env` no front (**G5**).
- **`web/src/types/ticket.ts`**: tipos locais do cliente HTTP, sem importar nada de `api/` (**G8**).

## Pastas e entradas fixas (não renomear nem mover)

- `api/src/main.ts`
- `api/src/jobs/triage-worker.ts`
- `api/src/config/`, `api/src/domain/`, `api/src/http/`, `api/src/services/`, `api/src/repositories/`, `api/src/integrations/`
- `api/src/**/*.test.ts` (testes unitários sem banco)
- `web/src/` e `web/src/main.tsx`

> **Atenção ao TypeScript (`api/tsconfig.json`):** o `tsc --noEmit` da API compila `src/`, `prisma/` e `test/` (incluindo testes de integração em `api/test/integration/`). Ao alterar tipos de domínio ou repositórios, rode `npm run gates` para garantir que `api/test/` continua compilando e que nenhum export interno ficou sem uso (`G10`).

## Isolamento de múltiplas cópias (worktrees)

O script `scripts/up.mjs` garante que várias worktrees rodem simultaneamente sem conflito:

1. **Identificador por cópia:** calcula um hash determinístico de 8 caracteres (`sha256` do `realpath` da raiz). Duas worktrees sempre geram IDs diferentes; repetir `npm run up` na mesma cópia reaproveita o mesmo ID.
2. **Portas dinâmicas livres:** aloca portas livres para Postgres (`5432+`), API (`4000+`) e Front (`5173+`), salvando o estado em `.balcao/state.json` (ignorado pelo Git).
3. **Postgres dedicado por cópia:** sobe um container e volume próprios via `docker compose -p balcao-<id>` com banco `balcao_<id>`.
4. **Anexos dedicados por cópia:** salva arquivos em `<copia>/.balcao/uploads` via `UPLOAD_DIR`.
5. **Worker e front acoplados à cópia:** o worker recebe o `DATABASE_URL` da cópia; o front recebe `VITE_API_URL` da API da cópia; a API libera `CORS_ORIGIN` para a porta do front da cópia.
6. **Idempotência e descida limpa:** `api/prisma/seed.ts` usa `upsert` para as contas e criação condicional para os chamados iniciais; `scripts/up.mjs` usa `npm ci` (respeitando os `package-lock.json`) e reinicia apenas os PIDs da própria cópia; `scripts/down.mjs` encerra os process groups (`-pid`) da API, worker e front e executa `docker compose -p balcao-<id> down`, sem afetar outras cópias.
