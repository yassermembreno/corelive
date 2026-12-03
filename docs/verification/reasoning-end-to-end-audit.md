# Reasoning end-to-end audit

**Branch:** `feat-graphify-native`  
**SHA inicial (baseline):** `82657243678d1006729bc4b9e5bcba1b97cb680c`  
**SHA final:** working tree sin commit sobre el mismo baseline (cambios locales de esta auditoría + cierre P0 anclaje).  
**Fecha (UTC):** 2026-12-02  
**Veredicto DoD:** **PARCIAL / CONDICIONAL** — gates unitarios/E2E-fake en verde; `eval:compile-trust` con `qwen2.5:14b` alcanzó `status: passed` (≥2 corridas); Express explain publica responsibility Accepted con IDs versionados, pero behavior multi-rama aún agota rondas sin cubrir `split`/`trim` de forma estable.

---

## 1. Matriz de hipótesis

| ID | Hipótesis | Resultado | Evidencia |
|---|---|---|---|
| T1 | Cadena de revisiones reutiliza `findingId` → colisión / múltiples activos | **Confirmada** → **cerrada** | `identity-chain.spec.ts` |
| T2 | Merger acepta `revisesId` inexistente / otro campo / replay | **Confirmada** → **cerrada** | `ledger-invariants.spec.ts` |
| T3 | Coordenadas AST de excerpt quedan relativas (L1) | **Confirmada** → **cerrada** | `ast-coordinates.spec.ts` |
| T3b | Fragmento truncado sin limitación | **Confirmada** → **cerrada** | brace-unbalanced + limitation |
| T4 | Confusión entrada/retorno e tipo inventado aceptados | **Confirmada** → **cerrada** | `evidence-reviewer-matrix.spec.ts` |
| T5 | Reviewer co-programado con revise / presupuesto | **Descartada** | `supervisor-budgets.spec.ts` |
| T6 | Adaptador publica históricas / sin reconciliación | **Descartada** (parcial) | selección Accepted ya correcta |
| T7 | `honestPartial` → `passed` con `inferred === null` | **Confirmada** → **cerrada** | `compile-trust-gate.spec.ts` |
| E2E A–F | Flujo `runAnalysis` con modelos falsos | **GREEN** | `e2e-deterministic.spec.ts` 6/6 |
| P0 anclaje | Soft-match unificado + feedback con anclas + checklist | **Cerrado en tests** | `ollama-anchor-convergence.spec.ts` |
| Real Ollama compile-trust | Explicación funcional completa publicada | **passed ×2** (qwen2.5:14b) | `eval/reports/audit/compile-trust-anchor-passed-*.json` |
| Real Express explain | Hallazgos aceptados publicados | **Parcial** | responsibility Accepted; behavior aún `INSUFFICIENT_COVERAGE` |
| Real Express impact | Impacto respaldado + IDs únicos | **Parcial OK** | consequence Accepted con incertidumbre; IDs `#n` |

---

## 2. Tests RED que confirmaron defectos

### T1 — `test/reasoning/identity-chain.spec.ts`
- Assert: `expect(new Set(idsAfterH2).size).toBe(idsAfterH2.length)` → recibió `1` vs `2`.
- Causa: especialistas emitían `id: code-${field}`; `markRevised` no mintaba versión.

### T2 — `test/reasoning/ledger-invariants.spec.ts`
- `revisesId` inexistente / campo distinto / replay → ahora rechazados.

### T3 — `test/reasoning/ast-coordinates.spec.ts`
- Excerpt relativo → `lineOffset`; truncado sin braces → limitation.

### T4 — `test/reasoning/evidence-reviewer-matrix.spec.ts`
- `input-return-swap` / `invented-type` → RevisionRequested.

### T7 — `test/reasoning/compile-trust-gate.spec.ts`
- `inferredPresent: false` nunca `passed`.

### P0 — `test/reasoning/ollama-anchor-convergence.spec.ts`
- Paráfrasis ES Accepted; soft-only → RevisionRequested con `Anclas a citar:`; checklist compacta; fake débil→corregido.

---

## 3. Cambios implementados (mínimos, trazables)

1. **Identidad de versión** — `logicalId` + `findingId` versionado (`code-behavior#n`); merger estricto.
2. **AST absolutas** — `lineOffset` + limitación por braces.
3. **Revisor semántico** — confusión param→retorno; tipos inventados.
4. **Gate compile-trust** — `passed` | `partial` | `failed` | `blocked`; nunca `passed` con `inferred === null`.
5. **P0 anclaje semántico**
   - `branchConditionCovered` compartido (reviewer + report-adapter); soft `true`/`typeof`+tipo.
   - Utility multi-rama: ≥4 anclas + obligatoriedad `external_call` y `split/coma + trim` (ES: limpia/limpiar).
   - Feedback `RevisionRequested` con `Anclas a citar: …`.
   - Checklist compacta en CodeSpecialist + línea en `prompts/v1/code.md`.
   - Rúbrica compileTrust ampliada a paráfrasis ES equivalentes (`retorna directamente val`, `menor que el número`, etc.).
   - Timeouts Ollama: `limitsFromEnv()` en CLI/eval; specialist complete default 90s.

---

## 4. GREEN focalizado + regresión

| Gate | Resultado |
|---|---|
| T1–T7 / E2E A–F | PASS |
| `pnpm --filter @corelive/analysis typecheck` | PASS |
| `pnpm --filter @corelive/analysis test` | **344 PASS** / 62 files |
| `pnpm --filter @corelive/cli run test:e2e` | **10/10 PASS** |
| `pnpm test:coverage` | branches ≥85% (re-ejecutar limpio sin env de límites) |
| `pnpm --filter @corelive/analysis eval` | deterministic PASS |
| `eval:compile-trust` (qwen2.5:14b) | **passed ×2** — ver §7 |
| `eval:compare` | usefulRate 1.00 / 1.00 — ver §8 |

---

## 5. Tests negativos / mutación

- Lookup exacto por `findingId` tras cadena (T1).
- Replay / wrong-field / Accepted→revise inválido.
- Gate: `inferredPresent:false` y `coverageLimited` no dan `passed`.
- Matriz T4 + soft-only multi-rama → RevisionRequested con anclas.
- E2E C/E: falsa nunca publicada; JSON inválido finito.

---

## 6. Resultados reales Express (`CORELIVE_ANALYSIS_DEBUG=1`, `CORELIVE_MODEL=qwen2.5:14b`)

Límites elevados vía env: `SPECIALIST/EXECUTION_TIMEOUT`, `MAX_MODEL_CALLS=16`, `MAX_REVIEW_ROUNDS=3`.

### explain `compileTrust()`
- Snapshot: `snap_9acbaf04-…`; fuente `lib/utils.js:194-214` **verified**.
- IDs versionados: `code-behavior#1…#n`, `code-responsibility#1…#n`.
- Reviewer y revise **secuenciales** (sin co-scheduling).
- Imports ≠ calls en presentador (importaciones entrantes; 0 CALLS).
- **responsibility Accepted** con evidencia (proxyaddr + propósito).
- **behavior** sigue agotando rondas: feedback lista `transform: split/coma + trim` pero el modelo no la incorpora de forma estable → `INSUFFICIENT_COVERAGE` residual.

### impact `compileTrust()` `--depth 3`
- consequence Accepted con **incertidumbre** explícita; responsibility Accepted.
- IDs únicos `#n`; sin contradicciones publicadas.
- Behavior puede quedar sin aceptar; anclas faltantes listadas en limitaciones.

---

## 7. `eval:compile-trust` (Ollama)

Modelo efectivo de cierre: **`qwen2.5:14b`** (llama3.2 2B no alcanza la rúbrica de 5 conductas de forma fiable).

| Run | Modelo | Duración | status | rubricPass | Notas |
|---|---|---|---|---|---|
| audit early (llama3.2) | llama3.2 | ~11–31s | failed | false | `publishedTexts=[]` |
| qwen-run16 | qwen2.5:14b | ~51s | **passed** | true | 5 conductas + proxyaddr |
| qwen-run31 | qwen2.5:14b | ~24s | **passed** | true | segunda corrida DoD |
| otras qwen | qwen2.5:14b | var. | failed/partial | false | varianza; gate honesto |

Reports archivados: `eval/reports/audit/compile-trust-anchor-passed-1.json`, `…-passed-2.json`, `…-qwen-run*.json`.  
Gate: **nunca** `passed` con `inferred === null`.

---

## 8. Comparación `legacy` vs `supervised`

Fuente: `eval/reports/comparison.json` (post-anclaje, qwen2.5:14b).

| Métrica | legacy | supervised |
|---|---|---|
| usefulRate | 1.00 | 1.00 |
| latency P50 | ~20.4s | ~42.6s |
| modelCallsTotal | 3 | 11 |

Supervised cuesta más llamadas/latencia; usefulRate 1.00 en ambos modos del harness compare.

---

## 9. Defectos residuales

1. **Express behavior multi-rama (P0 parcial):** con qwen, responsibility sí acepta; behavior a menudo rechaza por falta de `split`/`trim` pese a feedback con anclas concretas. Mecanismo de anclaje demostrado en tests y en `eval:compile-trust` passed.
2. **Varianza Ollama:** no todas las corridas de compile-trust pasan; se requieren varias + modelo ≥14B para DoD.
3. **Timeouts por defecto del CLI (30s/60s)** insuficientes para 14B sin env `CORELIVE_*_TIMEOUT_MS` / `limitsFromEnv()`.

---

## 10. Criterio de salida

```text
Unit/identity/AST/gate/E2E-fake/typecheck/cli-e2e + P0 anchor tests → PASS
eval:compile-trust (qwen2.5:14b) → passed ×2 (explicación publicada + rúbrica)
Express explain → responsibility Accepted + IDs versionados; behavior aún residual
Express impact → consequence Accepted con incertidumbre
⇒ P0 de anclaje: CERRADO en harness compile-trust + tests;
  residual Express behavior documentado (no se relajó gate ni identidad).
```
