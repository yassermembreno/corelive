# Human-readable analysis reports

CoreLive prints a deterministic Spanish presentation for `corelive explain` and `corelive analyze impact` by default. The structured `AnalysisReport` JSON is unchanged and available with `--json`.

## Sections

1. **Componente** — name, translated type, location, documented responsibility when `observed.rationale` is present.
2. **Resumen** — structural facts from `derived` (counts, truncation).
3. **Dependencias / Componentes relacionados** — translated edge roles with direct vs indirect depth.
4. **Interpretación (hipótesis)** — only when `inferred` is non-null (never rejected model text).
5. **Qué conviene revisar** — review candidates from the walk; never a confirmed production failure.
6. **Evidencia** — file paths / locations from the report, plus verified source provenance when `--repo` succeeds.
7. **Limitaciones** — policy and degradation notes backed by `limitations[]` (and source-evidence status).

No language model is used to reformat the report. Graphify node ids are omitted unless `--debug` is set.

## Edge glossary

| EdgeType | Human phrasing | Meaning |
| --- | --- | --- |
| `CALLS` | llamada estructural | Structural invocation in the indexed graph. Not confirmed runtime execution. |
| `IMPORTS` | importación | Module binding. Never described as a call. |
| `REFERENCES` | mención | Weak mention. Neither call nor import. |
| `CONTAINS` | contención jerárquica | Hierarchy only; excluded from default impact walks. |

Depth 1 is “directa”; greater depth is “indirecta (profundidad N)”. Duplicate names at the same depth and relation are grouped.

Empty neighbor lists state that the **indexed graph** has no such relation. That does **not** prove real-world absence of dependencies.

## Source evidence (`--repo`)

`SourceIdentity` stores `sourceId`, optional remote `repositoryUri`, `commitSha`, `dirty`, and `contentFingerprint`. It does **not** store a local checkout path.

**Minimum requirement:** the caller must pass an explicit repository root (`--repo` / `repositoryRoot`). CoreLive:

1. Recomputes `contentFingerprint` for that root.
2. Requires equality with `snapshot.identity.contentFingerprint`.
3. Reads only relative `filePath` values that stay inside the root after `realpath` (rejects traversal and symlink escapes).
4. Uses `startLine`/`endLine` when reliable; does not invent end bounds.

It does **not** clone `repositoryUri` or invert the local source catalog (`path → sourceId`) to guess a checkout. If the root is missing or the fingerprint differs, the human report states that source evidence is unavailable; `--json` still emits only `AnalysisReport`.

Fingerprint mismatch can be caused by any change covered by the Phase 0 formula (HEAD, full diff, untracked files), including unrelated files.

## Inference degradation

When Ollama returns invalid output, times out, or errors:

- `observed` and `derived` remain intact.
- `inferred` is `null`.
- Human output shows a short warning and the structural explanation.
- Technical reasons stay in `limitations[].message` and analysis logs (visible via `--json` / `--debug`).
