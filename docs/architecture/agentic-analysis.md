# Agentic analysis architecture (Phase 2+)

```text
CLI / runAnalysis(request, dependencies)
          |
          v
AnalysisOrchestrator
          |
          +-- ComponentQueryTool
          +-- DependencyTool
          +-- queryIncomingByRole  (shared explain/impact incoming walk)
          +-- EvidenceTool
          +-- SourceEvidenceTool  (optional; explicit repositoryRoot; JS/TS AST body)
          |
          v
ContextAssembler  (authorized ids + untrusted data envelope
                   + optional untrustedSource)
          |
          +-- reasoning: 'legacy' -------------> ExplanationSpecialist
          |                                      (comparison baseline)
          |
          +-- reasoning: 'supervised' (default)
                      |
                      v
              SharedReasoningContext (per execution / snapshot)
                      |
                      v
              ReasoningSupervisor + DeterministicPlanningStrategy
                      |
                      +-- DependencySpecialist (deterministic)
                      +-- CodeSpecialist (LanguageModel port)
                      +-- ImpactSpecialist (impact only; LanguageModel port)
                      +-- EvidenceReviewer (deterministic gate)
                      |
                      v
              ContributionMerger (optimistic basedOnVersion)
                      |
                      v
              adaptContextToInferred → validateInferred
                      |
                      v
AnalysisReport { observed, derived, inferred, limitations }
          |
          v
ReportPresenter  (deterministic Spanish text; outside the model)
```

`ReportPresenter` never calls a language model. Source excerpts enter specialist payloads as `untrustedSource` and do not authorize new graph edges. See [`docs/analysis/human-readable-report.md`](../analysis/human-readable-report.md).

Supervised audit (`executionId`, ledger summary) is returned beside the report on `AnalysisSuccess.reasoning`, same pattern as `sourceEvidence` — never forced into `AnalysisReport`.

LangGraph.js was evaluated and **not** adopted. See [`langgraph-evaluation.md`](./langgraph-evaluation.md).

## Knowledge separation

| Block | Owner | Contents |
| --- | --- | --- |
| `observed` | snapshot tools | Node, locations, literal relations, evidence records, `rationale` |
| `derived` | graph algorithms | Neighborhood walks, typed consumer lists, truncation |
| `inferred` | specialists + deterministic gate | Hypotheses and relation claims validated against authorized ids |
| `limitations` | orchestrator / supervisor | Missing evidence, truncations, policy warnings, specialist failures |

The model never mutates `observed` or `derived`. Failed inference yields `inferred: null` (legacy) or partial accepted claims (supervised) with facts intact.

`rationale` is documentary only (`DOCUMENTED_BY` / Graphify `rationale_for` / `cites`). Otherwise it is `null`. Symbol names never fill motivation.

## Edge semantics for impact

| EdgeType | Role in impact | Default walk |
| --- | --- | --- |
| `CALLS` | Structural consumer (invocation) | yes |
| `IMPORTS` | Module binding | yes |
| `REFERENCES` | Weak mention | yes |
| `CONTAINS` | Hierarchy only | **excluded** unless explicitly requested |
| `RELATED_TO` | Unmapped | excluded |

Reachability is not a confirmed production failure. Each EdgeType is walked independently so imports do not collapse call consumers.

## Specialists (supervised)

- Port: `LanguageModel.complete({ system, prompt, timeoutMs })`
- Adapter: Ollama (`CORELIVE_OLLAMA_HOST`, `CORELIVE_MODEL`)
- Prompts: `packages/analysis/prompts/v1/`
- Repository text is untrusted data; instructions inside comments/tests/docs/source excerpts are ignored
- Optional `untrustedSource` may support responsibility/behavior hypotheses; relational `claims` still require `authorizedRelations`
- Evidence Reviewer uses `validateClaimsAgainstGraph` — never a second LLM as authority
- Logging records operation, latency, `executionId`, `specialistId`, `contextVersion` without dumping secrets or source

## Legacy path

`ExplanationSpecialist` remains available via `reasoning: 'legacy'` for A/B comparison (`eval/run-comparison.ts`). Blind same-prompt retries stay only in that path.

## Test evidence

See [`docs/analysis/test-evidence-coverage.md`](../analysis/test-evidence-coverage.md). Graphify 0.9.16 did not emit test-path `CALLS` in the coverage fixture, so `TestEvidenceTool` is postponed. The `TestEvidence` Zod contract remains in `@corelive/analysis` and is not persisted into `KnowledgeSnapshot`.

Given–When–Then scenario generation is explicitly out of P0.
