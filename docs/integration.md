# Integrating with `@corelive/analysis`

## Contract

```ts
import { runAnalysis, presentReport } from '@corelive/analysis';

const result = await runAnalysis(
  {
    operation: 'explain' | 'impact',
    symbol: string,
    snapshotId?: string,
    maxDepth?: number,      // 0..5
    edgeTypes?: EdgeType[],
    noModel?: boolean,
  },
  {
    graphRepository,        // GraphRepository (required)
    model?: LanguageModel | null,
    logger?: AnalysisLogger,
    limits?: Partial<AnalysisLimits>,
    repositoryRoot?: string, // explicit checkout for SourceEvidenceTool
  },
);

if (result.ok) {
  // Programmatic contract: AnalysisReport (Zod). Unchanged.
  const report = result.value;
  // Optional side channel — never folded into the report JSON.
  const sourceEvidence = result.sourceEvidence;

  // Deterministic human presentation (CLI default).
  console.log(
    presentReport(report, {
      sourceEvidence: sourceEvidence
        ? { ...sourceEvidence, status: sourceEvidence.status }
        : { status: 'not_requested' },
    }),
  );
}
```

Inputs and the returned `AnalysisReport` are validated with Zod. Human text is a presentation layer only; it does not change the public report schema.

## Errors

| Code | Meaning |
| --- | --- |
| `INVALID_REQUEST` | Request failed Zod validation |
| `SNAPSHOT_NOT_FOUND` | Missing snapshot |
| `SYMBOL_NOT_FOUND` | No matching node |
| `SYMBOL_AMBIGUOUS` | Multiple matches (candidates listed) |

## Example

[`examples/consume-analysis.ts`](../examples/consume-analysis.ts) imports the package from outside the CLI, injects an in-memory repository, runs `explain` with `noModel: true`, and writes JSON.

```bash
pnpm exec tsx examples/consume-analysis.ts
```

## CLI

```bash
corelive query who-calls|dependencies|dependents|path|evidence <symbol> [--json] [--debug] [--repo path]
corelive explain <symbol> [--snapshot id] [--json] [--no-model] [--repo path] [--debug]
corelive analyze impact <symbol> [--snapshot id] [--depth n] [--type EdgeType] [--json] [--no-model] [--repo path] [--debug]
```

- Default: human-readable Spanish (`query-presenter` / `presentReport`).
- `--json`: structured payloads (`NeighborQueryResult` / `AnalysisReport`). Analysis JSON never includes `sourceEvidence`.
- `--repo`: explicit repository root for verified source excerpts (analysis + `query evidence`).
- `--debug`: include Graphify ids and technical limitation messages.
- `--no-model` exercises deterministic infrastructure. It does **not** demonstrate the agentic specialist.

`derived.explain` is **additively** extended with `moduleBindings` and `references` (default `[]`) for incoming IMPORTS/REFERENCES parity with impact. Existing `callers` remains.

See [`docs/analysis/human-readable-report.md`](analysis/human-readable-report.md).

## Security notes

- The LLM cannot open SQLite, the filesystem, or shell tools directly.
- Source retrieval is a separate deterministic tool gated by an explicit root and fingerprint match.
- Evidence and repository text are treated as untrusted data in the specialist payload.
- Logs omit prompts, source snippets, and environment secrets.
