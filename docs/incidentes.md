# Registro de Incidentes do Harness

Este documento registra erros reais ocorridos com o agente durante a instalação do harness e a refatoração do Balcão, e a mudança concreta feita no harness para impedir que cada erro se repita.

---

## Incidente 1 — Arquivos sem uso (G10) ignorados pelo parser do Knip 6

- **O que aconteceu:** Ao implementar `scripts/gates.mjs` para a regra `G10`, o agente assumiu o formato JSON do Knip 5 (onde arquivos não utilizados aparecem no array de topo `parsed.files`). Como o projeto instalou o Knip 6 (`knip@6.59.0`), arquivos mortos passaram a ser emitidos dentro de `parsed.issues[].files`. Na primeira execução de `npm run gates` sobre o legado, 45 violações apareceram, mas o arquivo morto `api/src/utils/legacy-sla.ts` passou sem ser reportado.
- **Mudança no harness:** Atualizado `scripts/gates.mjs` para ler arquivos sem uso tanto em `issue.files` (Knip 6) quanto em `parsed.files` (retrocompatibilidade), além de paralelizar as verificações independentes dos gates. A rodada seguinte imediatamente acusou `G10 api/src/utils/legacy-sla.ts`, e o `kit-gates/verificar.sh` confirmou `G10-a-arquivo-sem-uso ... barrada`.
- **Commit da mudança:** `e0b5b9e` (`fix(gates): parse Knip 6 issue.files for unused files and parallelize checks`)

---

## Incidente 2 — Relatório JSON do Vitest sujando o working tree durante `npm run gates`

- **O que aconteceu:** Na execução da regra `G3` (`vitest run --reporter=json`) dentro de `scripts/gates.mjs`, o Vitest 5 gerou o artefato `api/.vitest/json/output.json` dentro do repositório. Ao finalizar a refatoração do PR #3 com `git add -A`, o agente chegou a commitar esse arquivo gerado. Além de poluir o histórico, qualquer geração de arquivo não ignorado durante `npm run gates` faz o `kit-gates/verificar.sh` falhar com o aviso de repositório sujo após cada rodada.
- **Mudança no harness:** Alterado `scripts/gates.mjs` para direcionar a saída JSON do Vitest para um arquivo temporário em `os.tmpdir()` (removido em `finally`) e adicionado `.vitest` ao `.gitignore`, removendo o artefato do controle de versão.
- **Commit da mudança:** `f358d45` (`fix(gates): write vitest JSON report to temp dir and ignore .vitest`)

---

## Incidente 3 — Falta de barreira mecânica contra regressões de isolamento multi-worktree, acoplamento em `domain/` e commits sem tipo/lint

- **O que aconteceu:** Mesmo após remover os endereços fixos (`http://localhost:4000`, `http://localhost:5173`, `/tmp/balcao/uploads`) e extrair tipos e erros para `api/src/domain/`, nada impedia que um agente em sessão futura voltasse a escrever `localhost:4000` fora de `config/`, importasse Prisma/Express em `api/src/domain/` ou fizesse commit com erro de tipo/lint antes de rodar `npm run gates`.
- **Mudança no harness:** Criadas duas regras próprias integradas ao `npm run gates` — **G11** (pureza de `api/src/domain/` em `gates/depcruiser.config.cjs` e `gates/check-ast.mjs`) e **G12** (proibição de literais `localhost:4000`, `localhost:5173`, `127.0.0.1:4000/5173` e `/tmp/balcao` fora de `config/` e testes em `gates/check-ast.mjs`), com exemplos versionados em `gates/exemplos/` — além do hook `.githooks/pre-commit` (ativado automaticamente no `npm run up`) que bloqueia commits com erro de tipo (`tsc --noEmit`) ou lint (`eslint --max-warnings=0`).
- **Commit da mudança:** `c7e3ed3` (`feat(gates): add custom rules G11/G12 with examples and pre-commit git hook`)

---

## Incidente 4 — Quebra de compilação em `api/test/integration/` e documentação legada enganosa

- **O que aconteceu:** Durante a refatoração de tipos do PR #3, o agente definiu `TicketReply.author` como opcional pensando apenas nos testes unitários de `api/src/services/`, quebrando a compilação TypeScript de `api/test/integration/ticket-repository.test.ts` (capturado pelo gate `G1` porque `api/tsconfig.json` compila `src`, `prisma` e `test`), além de deixar tipos internos (`ReplyAuthor`, `TicketGroupedCounts`) exportados sem uso (`G10`). Em paralelo, a auditoria do `CLAUDE.md` original mostrou instruções falsas que induzem agentes a erros sistemáticos (caminhos inexistentes como `api/src/controllers/`, comando falso `npm run migrate`, uso de `axios` inexistente e recomendação explícita de `any` e `kill -9`).
- **Mudança no harness:** Substituído `CLAUDE.md` por um redirecionamento direto para `AGENTS.md` (índice enxuto de 45 linhas com apenas comandos e caminhos verificados), destacando explicitamente em `AGENTS.md` e `docs/arquitetura.md` que `G1` compila `api/test/` e que `G10` barra exports internos não utilizados.
- **Commit da mudança:** `e5d66a0` (`docs(harness): add concise AGENTS.md, redirect CLAUDE.md, rewrite README and docs`)
