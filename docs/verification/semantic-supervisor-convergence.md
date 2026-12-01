# Semantic correctness & supervisor convergence

## Causa raíz (Impact ×4 en v4)

Tras Evidence Reviewer, el planner emitía **una `revise_finding` por cada** fila `RevisionRequested` y el supervisor las ejecutaba en `Promise.all` con el mismo `contextVersion` → logs “Impact v4” ×N.

Además, `markRevised` **añadía** una fila `Revised` y **dejaba** la original en `RevisionRequested`, así que `entriesNeedingRevision` seguía viéndola. `taskIdempotencyKey` no incluía `reviewRounds`, y `completedTaskKeys` se registraba **antes** del merge (un `MERGE_REJECTED` consumía el cupo).

## Correcciones

1. **SemanticFactsExtractor** (`packages/analysis/src/tools/semantic-facts-extractor.ts`): hechos AST (params, ramas, returns, calls, transformations, limitations). Cableado: SourceEvidence → `assembleContext` → `promptPayload.semanticFacts` → `AnalysisSeed` (sin mutar el grafo ni el JSON público del reporte).
2. **Nivel 2 semántico** en `hypothesis-quality` / Evidence Reviewer: contraste entrada≠retorno, absolutos vs ramas, incertidumbre en `external_call`.
3. **Convergencia**:
   - `markSuperseded` al merge con `revisesId`
   - `taskId = revise-${id}-r${reviewRounds}`; idempotencia con `reviewRounds` + feedback
   - `completedTaskKeys` solo tras merge ok en revisiones
   - como máximo **una** `revise_finding` por especialista/ola; supervisor serializa revises
   - sin `bumpVersion` en merge vacío si el especialista sigue con `RevisionRequested`
4. Prompts Code/Impact + logs `specialistResult` vs `mergeStatus` + `SupervisorRunResult.metrics`.

## Contratos semánticos

- Parámetros ≠ retornos; no inferir tipo de retorno desde tipos de parámetro.
- `returns.kind === 'external_call'` ⇒ limitation + no tipado fuerte sin incertidumbre.
- Impact: solo `consequences` defendibles; vacío ⇒ `IMPACT_NO_CONSEQUENCES`, no relleno de responsibility/behavior.

## Verificación

| Check | Resultado |
| --- | --- |
| `pnpm --filter @corelive/analysis test` | 229+ tests OK |
| `pnpm --filter @corelive/cli run test:e2e` | 10/10 OK |
| `pnpm test:coverage` | branches ≥85% (analysis 85.3%) |
| `pnpm --filter @corelive/analysis eval:compare` | usefulRate 1.00 supervised |
| Express `explain compileTrust()` | source verified; hipótesis sin eco trivial “returns a function” |
| Express `analyze impact compileTrust()` | **1 revise Impact por versión** (`revise-…-r1` @v4, `…-r2` @v6); no ×N paralelo |

### Métricas antes/después (Impact)

| | Antes | Después |
| --- | --- | --- |
| Revises en misma `contextVersion` | N en paralelo (p.ej. ×4 @v4) | ≤1 por ola/especialista |
| Filas `RevisionRequested` tras revise | Persistían (stale) | `Superseded` |
| Cupo idempotencia si merge falla | Consumido | No en revise |

## Limitaciones

- El modelo aún puede producir hipótesis imperfectas; el gate determinista rechaza confusiones claras, no garantiza prosa perfecta.
- Consecuencias Impact pueden agotar `maxReviewRounds` si el LLM no cumple el contrato de incertidumbre/candidato.
- `semanticFacts` es seed/prompt interno; no se publica como campo nuevo de `AnalysisReport`.

## SHA

Se documenta en el commit de esta entrega (`git rev-parse HEAD` tras el commit).
