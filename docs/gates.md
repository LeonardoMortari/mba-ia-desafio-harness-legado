# Gates e Hook de Pré-Commit

## Comando único

```bash
npm run gates
```

O orquestrador (`scripts/gates.mjs`) executa todas as verificações em paralelo **sem parar na primeira falha**, deduplica e imprime ao final uma linha por violação no formato:

```text
<ID> <caminho/relativo/do/arquivo>
<ID> <api|web>/package.json <nome-da-dependencia>
```

Retorna código `0` quando não há violações e `1` caso contrário. O relatório JSON do Vitest é gravado em `os.tmpdir()` e apagado ao final para nunca sujar o `git status`.

## Matriz de regras (G1–G12)

| Regra | Invariante | Ferramenta / implementação |
|---|---|---|
| **G1** | Zero erro de tipo em `api/` e `web/` | `tsc --noEmit` em `api/` e `web/` |
| **G2** | Lint sem erro nem warning (`no-unused-vars`, `no-explicit-any`) | ESLint (`eslint.config.mjs`, `--max-warnings=0 --format json`) |
| **G3** | Testes unitários da API (`api/src/**/*.test.ts`) passam sem banco | Vitest (`vitest run --reporter=json`) |
| **G4** | `api/src/http/` não importa `@prisma/client` nem `api/src/repositories/` | `dependency-cruiser` (`gates/depcruiser.config.cjs`) + AST TS (`gates/check-ast.mjs`) |
| **G5** | `process.env` só em `api/src/config/`; `import.meta.env` só em `web/src/config/` | AST TypeScript Compiler API (`gates/check-ast.mjs`) |
| **G6** | `api/src/services/` não importa `express`, `multer` nem `api/src/http/` (incl. `import type`) | `dependency-cruiser` (`tsPreCompilationDeps: true`) + AST TS (`gates/check-ast.mjs`) |
| **G7** | `openai` só é importado em `api/src/integrations/` | `dependency-cruiser` + AST TS (`gates/check-ast.mjs`) |
| **G8** | `web/` não importa arquivos de `api/` (incl. `import type`) | `dependency-cruiser` + AST TS (`gates/check-ast.mjs`) |
| **G9** | Zero imports circulares em `api/src/` e `web/src/` | `dependency-cruiser` (`circular: true`) |
| **G10** | Zero arquivos, exports (incl. tipos) ou dependências sem uso em `api/` e `web/` | Knip (`gates/knip.api.json`, `gates/knip.web.json`, `--reporter json`) |
| **G11** *(própria)* | `api/src/domain/` é puro (não importa outras camadas nem Express/Multer/Prisma/OpenAI) | `dependency-cruiser` (`tsPreCompilationDeps: true`) + AST TS (`gates/check-ast.mjs`) |
| **G12** *(própria)* | Proíbe endereços locais fixos (`localhost:4000`, `localhost:5173`, `127.0.0.1:4000/5173`, `/tmp/balcao`) fora de `config/` e testes | AST TypeScript Compiler API (`gates/check-ast.mjs`) |

## Motivação e exemplos das regras próprias

### G11 — Pureza de `api/src/domain/`
- **Motivação:** durante a refatoração do legado, `api/src/domain/` passou a concentrar erros de negócio (`DomainError`), DTOs (`UploadedFile`) e utilitários puros (`formatTicketRef`) compartilhados entre camadas — inclusive para quebrar o ciclo `ticket-service ↔ notification-service` (**G9**). Proteger `domain/` impede acoplamento à infraestrutura e evita o retorno de ciclos.
- **Exemplo versionado:** `gates/exemplos/G11/violacao-g11.ts.modelo`
- **Como testar:**
  ```bash
  cp gates/exemplos/G11/violacao-g11.ts.modelo api/src/domain/violacao-g11.ts
  npm run gates   # Falha listando G11 api/src/domain/violacao-g11.ts
  rm api/src/domain/violacao-g11.ts
  ```

### G12 — Proibição de endereços locais hardcoded fora de `config/`
- **Motivação:** o legado tinha `http://localhost:4000`, `http://localhost:5173` e `/tmp/balcao/uploads` espalhados em rotas, serviços e páginas do front, impedindo duas worktrees de rodarem juntas. Esta regra garante que nenhum agente volte a introduzir portas ou diretórios locais fixos fora de `config/`.
- **Exemplo versionado:** `gates/exemplos/G12/violacao-g12.ts.modelo`
- **Como testar:**
  ```bash
  cp gates/exemplos/G12/violacao-g12.ts.modelo web/src/violacao-g12.ts
  npm run gates   # Falha listando G12 web/src/violacao-g12.ts
  rm web/src/violacao-g12.ts
  ```

## Validação com o `kit-gates/`

Com o `git status` limpo:

```bash
bash kit-gates/verificar.sh . "npm run gates"
```

## Git hook `pre-commit`

O arquivo versionado `.githooks/pre-commit` roda verificação de tipos (`tsc --noEmit` em `api/` e `web/`) e lint (`eslint --max-warnings=0` em `api/src` e `web/src`) antes de cada commit. Em um clone novo, `npm run up` ativa o hook automaticamente com `git config core.hooksPath .githooks`.
