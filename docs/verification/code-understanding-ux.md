# Verification — shared code understanding & human UX

Date: 2026-12-01  
Scope: shared incoming walk, AST source evidence, query/explain/impact presenters

## Commands

```bash
pnpm --filter @corelive/analysis test
pnpm --filter @corelive/analysis eval
pnpm --filter @corelive/analysis eval:model
pnpm --filter @corelive/cli run test:e2e
```

## Results

| Suite | Result |
| --- | --- |
| Unit (`@corelive/analysis` test) | **PASS** — 60 tests |
| Deterministic eval | **PASS** — 14/14 (explain lists incoming IMPORTS/REFERENCES) |
| Agentic Ollama (`llama3.2`) | **PASS** — `claimFidelity=true` |
| CLI e2e (sequential) | **PASS** — 10/10 |
| Express `compileTrust()` regression | **PASS** (below) |

## Before / after (conceptual)

| Aspect | Before | After |
| --- | --- | --- |
| `explain` incoming | Only CALLS depth 1 (`callers`) | Shared walk: CALLS + IMPORTS + REFERENCES |
| Query CLI | English, IDs always, no `--json` | Spanish human default; `--json` / `--debug` |
| Source range | Single-line `RANGE_PARTIAL` when no `endLine` | JS/TS AST recovers full body when matchable |
| `compileTrust()` explain | Missed `application.js` import | Lists importadores (same facts as impact) |

## Express `compileTrust()` (regression only)

| Command | Key facts (aligned) |
| --- | --- |
| `query dependents --type IMPORTS` | `application.js` importa |
| `explain --no-model --repo …` | 4 importaciones entrantes; 0 llamadas; AST `lib/utils.js:194-214` |
| `analyze impact --depth 3` | Mismos 4 import bindings; 0 CALLS; truncado |

No contradictory CALLS-vs-IMPORTS claims across commands.

## Limitations

| Limitation | Notes |
| --- | --- |
| AST JS/TS only | Other languages stay partial without `endLine` |
| Fingerprint whole-checkout | Unrelated dirty files invalidate `--repo` reads |
| Graphify parallel e2e | `test:e2e` runs with `--fileParallelism=false` to avoid extract contention |
| Unresolved index warnings | Still index-time only; not replayed into reports |
| `derived.explain` additive fields | `moduleBindings` / `references` default `[]` for older payloads |
