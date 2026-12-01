# Human-readable analysis & query reports

CoreLive prints deterministic Spanish presentation for `query`, `explain`, and `analyze impact` by default. Structured JSON remains available with `--json`.

## Command matrix

| Command | Responsibility | Human default | `--json` | `--debug` | `--repo` |
| --- | --- | --- | --- | --- | --- |
| `query who-calls` | Deterministic CALLS callers | Yes | Yes | Yes | — |
| `query dependencies` | Deterministic outgoing edges | Yes | Yes | Yes | — |
| `query dependents` | Deterministic incoming edges | Yes | Yes | Yes | — |
| `query path` | Deterministic directed path | Yes | Yes | Yes | — |
| `query evidence` | Provenance records | Yes | Yes | Yes | Optional source excerpt |
| `explain` | Observed/derived + optional LLM | Yes | AnalysisReport only | Yes | Source evidence |
| `analyze impact` | Incoming walk + optional LLM | Yes | AnalysisReport only | Yes | Source evidence |

`query` never invokes a language model. `explain` / `impact` may use Ollama; on failure they still print the structural human report.

## Shared layers

- **SourceEvidenceTool** — fingerprint-gated file read; JS/TS AST body recovery when `endLine` is missing.
- **queryIncomingByRole** — shared incoming CALLS/IMPORTS/REFERENCES walk for explain and impact.
- **Presenters** — `relation-phrases`, `format`, `query-presenter`, `report-presenter`.

## Edge glossary

| EdgeType | Human phrasing | Meaning |
| --- | --- | --- |
| `CALLS` | llamada estructural | Structural invocation. Not confirmed runtime execution. |
| `IMPORTS` | importación | Module binding. Never described as a call. |
| `REFERENCES` | mención | Weak mention. |
| `CONTAINS` | contención jerárquica | Hierarchy; excluded from default impact walks. |

## Explain vs impact parity

Both operations use the same incoming participation helper. `derived.explain` keeps `callers` (CALLS) and adds additive `moduleBindings` / `references` so an import visible on impact is also visible on explain.

## Source evidence (`--repo`)

Requires an explicit repository root. Recomputes `contentFingerprint` and refuses mismatches. Does not clone remotes or invert the source catalog. JS/TS: AST may recover `endLine` from `startLine` + symbol name; other languages stay partial when only `startLine` is known.

## Inference degradation

Invalid / timeout / error → `inferred: null`, brief human warning, technical detail in `--json` / `--debug` / logs.
