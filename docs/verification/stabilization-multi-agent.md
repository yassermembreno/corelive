# Verification — stabilization & multi-agent hardening

Date: 2026-12-01  
Branch: `feat-graphify-native`  
Scope: E2E diagnostics, supervisor review barrier, blackboard immutability/rebase, evidence quality, specialist contracts, presenter/logging

## 1. Root cause of the three phase2 E2E failures

In this environment the three cases in `apps/cli/test/phase2-analysis-cli.spec.ts` already exit 0 for `index` → `explain`/`impact` with `--no-model` (Graphify `0.9.16` available, mini-repo indexes cleanly).

`--no-model` never enters the supervised specialist loop, so orchestration defects cannot produce those failures. An exit code `1` must come from `index` (`FAILED`) or analysis (`SNAPSHOT_NOT_FOUND` / `SYMBOL_*` / invalid request).

Mitigation kept: `expectExitZero` now fails with command, `exitCode`, `stdout`, and `stderr` so the next regression identifies the stage immediately. Temp `CORELIVE_DATA_DIR` isolation and cleanup are unchanged.

## 2. Files changed (high level)

- Supervisor / policy: `reasoning-supervisor.ts`, `execution-policy.ts`, `types.ts`
- Blackboard: `shared-reasoning-context.ts`, `contribution-merger.ts`
- Review: `evidence-reviewer.ts`, `hypothesis-quality.ts`
- Specialists / prompts: `code-specialist.ts`, `impact-specialist.ts`, `prompts/v1/code.md`, `impact-specialist.md`, `explain.md`, `impact.md`
- Presentation / CLI: `report-presenter.ts`, `phase2-analysis-cli.spec.ts`, orchestrator wiring, exports
- Tests: `hardening.spec.ts`, presenter + supervisor updates

## 3. Supervisor & blackboard

Sequence enforced for `impact`:

```text
Dependency ∥ Code → Impact → Evidence Reviewer → publish Accepted only
```

`explain` omits Impact. `reviewedContextVersion` invalidates prior reviews when new findings arrive. Failed specialists do not satisfy `dependsOn`. Contribution merges no longer silently rewrite `basedOnVersion`; compatible stale writes rebase with audit fields; rejected findings cannot reappear via duplicate merge. Shared views are deep-frozen with a read-only `Map` proxy.

## 4. Test results

| Suite | Result |
| --- | --- |
| `@corelive/analysis` typecheck | PASS |
| `@corelive/analysis` test | PASS — 98 tests |
| Deterministic eval | PASS — 14/14 |
| Agentic eval (`llama3.2`) | PASS — claimFidelity=true, evidenceCoverage=1 |
| Legacy vs supervised compare | PASS — see §5 |
| `@corelive/cli` typecheck | PASS |
| `@corelive/cli` test | PASS — 16 tests |
| `@corelive/cli` test:e2e | PASS — 10 tests |

## 5. Legacy vs supervised

From `eval/reports/comparison.json` (Ollama `llama3.2`):

| Metric | Legacy | Supervised |
| --- | --- | --- |
| usefulRate | 1.00 | 1.00 |
| claimFidelityPassRate | 0.33 | 1.00 |
| functionalRubricPassRate | 0.33 | 1.00 |
| rejectedInferenceRate | 0.67 | 0.00 |
| latency P50 | ~4909 ms | ~2298 ms |
| modelCalls | 3 | 4 |

## 6. Express `compileTrust()` (external)

Indexed `../express` into disposable `CORELIVE_DATA_DIR`.

Observed:

- AST range `lib/utils.js:194-214` (verified source evidence)
- Structural walk: 0 CALLS consumers, 4 IMPORTS bindings — IMPORTS not labeled as calls
- `--no-model` human Spanish output; `--json` remains `AnalysisReport` without `sourceEvidence`
- Supervised order on impact (stderr): dependency/code → impact → evidence-reviewer (single completion log each)
- Model prose still varies; Level-1/2 review rejects trivial English patterns and consequence texts lacking candidate + uncertainty

## 7. Residual risks

- LLM narrative quality remains non-deterministic; heuristics catch trivial/echo cases, not every factual inversion
- Graphify unresolved external refs still drop edges at index time (warnings only)
- Source root must be passed via `--repo`; fingerprint is whole-checkout
- Semantic LLM reviewer interface exists but is unused by default (deterministic Level-2 only)

## 8. Commit SHA

`0a33700abf44057f03713063a0f7f42c69cdd86e` (`0a33700`)
