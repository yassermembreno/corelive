# Evaluation

Phase 2 keeps two independent suites. Metrics are never mixed.

## Unit test coverage

Instrumented with Vitest `@vitest/coverage-v8` over each package `src/**`.

```bash
pnpm --filter @corelive/analysis test:coverage
pnpm test:coverage
```

Measures lines, functions, statements, and branches. **Threshold: ≥85%** on all four metrics for `@corelive/analysis`, `@corelive/core-engine`, `@corelive/graph`, `@corelive/source-graphify`, `@corelive/storage-sqlite`, and `@corelive/cli` (unit specs only).

Does **not** measure: CLI e2e (spawned child processes), Ollama evals (`eval:model` / `eval:compare`), or prompt markdown under `prompts/`.

### Recorded run (2026-12-01)

| Package | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| `@corelive/analysis` | 94.21% | 85.04% | 95.93% | 95.27% |
| `@corelive/core-engine` | 96.29% | 86.41% | 100% | 96.29% |
| `@corelive/graph` | 94.44% | 85.61% | 100% | 96.44% |
| `@corelive/source-graphify` | 92.65% | 87.28% | 94.36% | 92.61% |
| `@corelive/storage-sqlite` | 95.34% | 90.32% | 100% | 95.34% |
| `@corelive/cli` | 97.81% | 90.74% | 97.72% | 97.76% |

## Deterministic

```bash
pnpm --filter @corelive/analysis eval
```

- Dataset: [`eval/dataset.json`](../eval/dataset.json) (14 cases; includes human presenter fidelity)
- Report: [`eval/reports/deterministic.json`](../eval/reports/deterministic.json)
- Uses in-memory fixture graphs (stable names/paths; no machine-absolute NodeIds)
- Covers explain, direct CALLS, transitive impact, IMPORTS vs CALLS, evidence validity, inconsistent evidence paths, ambiguity, missing symbols, null rationale, truncation, CONTAINS exclusion, absent test evidence, and motivation nulling
- `--no-model` / `noModel: true` only — does not prove agentic capability

## Agentic

```bash
CORELIVE_MODEL=llama3.2 pnpm --filter @corelive/analysis eval:model
```

Requires a reachable Ollama (`CORELIVE_OLLAMA_HOST`, default `http://127.0.0.1:11434`) and a pulled model (`CORELIVE_MODEL`).

Measures:

- JSON / Zod validity
- Evidence fidelity (refs ⊆ authorized ids)
- Unsupported claims (motivation without rationale, import-as-behavior, path-as-failure)
- Rubric: concise, hypothesis markers, no name-based motivation
- Latency and degradation (`inferred: null` with facts intact)

Report: [`eval/reports/agentic.json`](../eval/reports/agentic.json)

## Legacy vs supervised comparison

```bash
CORELIVE_MODEL=llama3.2 pnpm --filter @corelive/analysis eval:compare
```

Runs the same fixture cases and model through `reasoning: 'legacy'` and `reasoning: 'supervised'`. Records useful-run rate, structural claim accuracy, functional rubric pass rate, unsupported claims, rejected-inference rate, latency P50/P95, model calls, and estimated tokens.

Report: [`eval/reports/comparison.json`](../eval/reports/comparison.json)

If Ollama is unavailable, the runner writes `status: "blocked"` and exits `2`. Do not declare multi-agent superiority without a completed comparison.

### Recorded run (2026-11-21)

| Field | Value |
| --- | --- |
| Status | `passed` |
| Model | `llama3.2` via local Ollama |
| Host | `http://127.0.0.1:11434` |
| Result | `inferredPresent: true`, `jsonValid: true`, `evidenceFidelity: true` |

If Ollama is unavailable, the runner writes `status: "blocked"` and exits `2`. That state means the agentic evaluation is **incomplete** — do not mark Phase 2 agentic complete from deterministic results alone.
