# Verification — human-readable reports & source evidence

Date: 2026-12-01  
Scope: `ReportPresenter`, specialist degradation UX, `SourceEvidenceTool`, CLI human default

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
| Unit (`@corelive/analysis` test) | **PASS** — 55 tests |
| Deterministic eval | **PASS** — 14/14 |
| Agentic Ollama (`llama3.2`) | **PASS** — `claimFidelity=true`, `evidenceCoverage=1` |
| CLI e2e | **PASS** — 10 tests (includes human default + `--json` regression) |
| Express `compileTrust()` manual | **PASS** (see below) |

## Express reference: `compileTrust()`

Indexed shallow clone of `expressjs/express` into a disposable `CORELIVE_DATA_DIR`.

```bash
corelive analyze impact 'compileTrust()' --depth 3 --no-model --repo <express-root>
```

Observed human output (abridged, facts from the report only):

- Location: `lib/utils.js:194`
- Related: `application.js` (direct import), `express.js` (depth 2 import), 2× `index.js` (depth 3 import)
- No structural CALLS consumers in the indexed graph
- Truncated at max depth; path is not a production failure
- Source evidence: partial (only `startLine` known — Graphify did not emit `endLine`)

`--json` still returns only `AnalysisReport` (no `sourceEvidence` field). Indexing emitted unresolved external-ref warnings; those are **not** invented into the human report because they are not persisted on the snapshot.

## Guarantees kept

- `AnalysisReport` schema unchanged
- `validateClaimsAgainstGraph` unchanged
- No Graphify / KnowledgeSnapshot / Phase 0–1 model changes
- Presenter is deterministic (no LLM reformatting)
- Source root must be explicit; fingerprint must match; traversal/symlink escapes rejected

## Limitations

| Limitation | Notes |
| --- | --- |
| No persisted repo path on `SourceIdentity` | Caller must pass `--repo` / `repositoryRoot` |
| Fingerprint is whole-checkout | Unrelated dirty/untracked files invalidate source reads |
| Partial ranges | Missing `endLine` → single-line partial excerpt; bounds are never invented |
| Unresolved index warnings | Shown at index time only; not replayed in explain/impact unless added to the report later |
| Neighbor disambiguation | Reaches expose names, not neighbor file paths; duplicates are grouped by name/depth/type |
