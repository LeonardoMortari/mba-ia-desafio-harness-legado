# AGENTS.md — Balcão

Porta de entrada para agentes. Mantenha o comportamento HTTP da API intacto (validado por `blackbox/`).

## Comandos

```bash
npm run up                                      # Sobe Postgres, API, worker e front isolados + hook
npm run down                                    # Derruba apenas esta cópia (sem afetar worktrees)
npm run gates                                   # Roda G1..G12 sem parar na 1ª falha
bash kit-gates/verificar.sh . "npm run gates"   # Valida G1..G10 (requer git status limpo)
```

Para rodar a suíte caixa-preta contra uma cópia no ar, preencha `<API_URL>` com o endereço impresso pelo `npm run up`:

```bash
(cd blackbox && npm ci && API_URL=<API_URL> npm test)
```

## Contas da seed

| Papel | E-mail | Senha |
|---|---|---|
| admin | `admin@balcao.dev` | `Admin@123` |
| atendente | `agente@balcao.dev` | `Agente@123` |
| cliente | `cliente@balcao.dev` | `Cliente@123` |

## Regras de camada e qualidade (G1–G12)

- **G1–G3:** zero erros de tipo (`api/` inclui `api/test/`), zero erros/warnings de lint (sem `any` e sem unused vars) e unitários (`api/src/**/*.test.ts`) verdes.
- **G4:** `api/src/http/` nunca importa `@prisma/client` nem `api/src/repositories/`.
- **G5:** `process.env` só em `api/src/config/`; `import.meta.env` só em `web/src/config/`.
- **G6:** `api/src/services/` nunca importa `express`, `multer` nem `api/src/http/` (nem `import type`).
- **G7:** `openai` só em `api/src/integrations/`.
- **G8:** `web/` nunca importa arquivos de `api/` (nem `import type`).
- **G9–G10:** zero imports circulares, zero arquivos/exports/tipos/dependências sem uso.
- **G11–G12:** `api/src/domain/` é puro (sem importar outras camadas/infra); zero `localhost:4000`, `localhost:5173` ou `/tmp/balcao` fora de `config/` e testes.
- **Proibido:** usar `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, excluir arquivos dos gates ou mover as pastas/entradas fixas.

## Onde está o detalhe

- Arquitetura, isolamento multi-worktree e pastas fixas: `docs/arquitetura.md`
- Especificação dos gates G1–G12, exemplos próprios e hook `pre-commit`: `docs/gates.md`
- Registro de incidentes e aprendizados do harness: `docs/incidentes.md`
- Visão geral e guia para humanos: `README.md`
