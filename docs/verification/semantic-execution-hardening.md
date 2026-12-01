# Semantic & execution hardening

## Causas raíz corregidas

1. **Budget under-count:** `ContributionMerger` era el único que incrementaba `modelCallsUsed`, y solo en merges `ok`. `MERGE_REJECTED` / timeouts outer perdían el gasto LLM.
2. **Ámbitos AST mezclados:** `SemanticFactsExtractor.walk` descendía a funciones anidadas y atribuía `return true/false` de `proxytrust` al símbolo outer.
3. **Golden/rubrica ausentes:** no había fixture Express congelado ni asserts estructurados / mustNever sobre explicaciones.
4. **Convergencia:** faltaban tests e2e de terminación finita y budget alineado tras reject.

## Archivos modificados / nuevos

- `packages/analysis/src/reasoning/execution-budget-tracker.ts` (nuevo)
- `packages/analysis/src/reasoning/reasoning-supervisor.ts` — charge pre-merge, reserva de ola
- `packages/analysis/src/reasoning/contribution-merger.ts` — sin mutar budget
- `packages/analysis/src/tools/semantic-facts-extractor.ts` — frontera de ámbito
- Golden: `test/fixtures/express-compile-trust.js`, `test/golden/*`
- Tests: budget tracker, extractor nested, convergence e2e, merger budget

## Tests y evaluación

| Check | Resultado |
| --- | --- |
| `pnpm --filter @corelive/analysis test` | 259 passed |
| `pnpm --filter @corelive/cli run test:e2e` | 10/10 |
| `pnpm test:coverage` | OK (analysis branches 85.49%) |
| `pnpm --filter @corelive/analysis eval` | 14/14 deterministic |
| `pnpm --filter @corelive/analysis eval:compare` | passed (Ollama disponible) |
| `typecheck` | errores **preexistentes** en specs ajenos (no introducidos aquí) |

## Golden tests

- `compile-trust-semantic-facts`: param `val`, ramas function/true/number/string, `proxyaddr.compile` + limitation, **sin** literales nested.
- Nested/callback/curried cases en `semantic-facts-extractor.spec.ts`.
- Rubrica mustAppear/mustNever en `compile-trust-explanation-rubric.spec.ts`.

## Consumo LLM antes / después

| Fuente | Antes (compare supervised) | Después |
| --- | --- | --- |
| `eval:compare` supervised calls | 6 (sesión previa) | **7** |
| Semántica | solo merges ok | **llamadas iniciadas** (reject/timeout incluidos) |

Impact Express: 1× code + 1× impact + 1× revise = 3 model calls registradas; revise serializado `@v4` (no ×N).

## Salidas Express

- **explain:** hipótesis con ramas true/número/cadena; 0 callers / importadores; `TOKENS_ESTIMATED`.
- **impact:** revise único `revise-impact-consequence-0-r1` @ contextVersion 4; sin fan-out paralelo; consecuencia revisada invalid → no bump vacío de hallazgos.

## Riesgos residuales

- Calidad LLM sigue variable (p.ej. omisión de incertidumbre proxyaddr en algunas corridas).
- `TOKENS_ESTIMATED` aparece siempre que los especialistas usan estimación local.
- Typecheck del package aún reporta fallos históricos en tests no tocados.

## SHA

Placeholder hasta commit; se actualiza en el commit de verificación.
