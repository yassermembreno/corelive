# LangGraph.js evaluation (CoreLive analysis)

Decision: **do not adopt LangGraph.js** for CoreLive multi-agent reasoning.

## Criteria

| Criterion | Own TypeScript orchestrator | LangGraph.js |
| --- | --- | --- |
| Shared state and reducers | Explicit `SharedReasoningContext` + optimistic `basedOnVersion` + serialized `ContributionMerger` | Graph state channels / reducers; would duplicate our ledger and validation invariants |
| Conditional planning | Small `DeterministicPlanningStrategy` with a later `PlanningStrategy` port for LLM planners | Conditional edges; still needs our policy and capability registry |
| Retries and review cycles | Ledger statuses + capped revision tasks with feedback hashes | Built-in loops; risk of unbounded retries unless we re-implement the same caps |
| Persistence / checkpointing | Explicitly out of scope (in-memory per execution) | Checkpointing is a main selling point we do not need |
| NestJS / TypeScript integration | Analysis is a pure library (`@corelive/analysis`); no NestJS in the repo | Extra graph runtime and adapter surface for little gain |
| Observability | Structured logs with `executionId`, `specialistId`, `contextVersion` | Framework traces plus our domain logs |
| Testability | Direct unit tests on merger, ledger, policy | Graph fixtures and framework mocks |
| Operational complexity | No new dependency | New runtime, version coupling, graph debugging |
| Framework coupling | Contracts (`Specialist`, `AgentContribution`) stay framework-free | Supervisor logic tends to live inside graph nodes |

## Conclusion

CoreLive already requires a deterministic validation gate (`validateClaimsAgainstGraph`), immutable observed facts, and publish rules that no graph framework will own for us. Introducing LangGraph.js would add operational complexity without covering those invariants, while our in-memory execution model does not benefit from checkpointing.

Revisit only if a side-by-side prototype shows a concrete win on conditional planning or observability that outweighs coupling. Until then, keep `SharedReasoningContext`, specialists, and contracts independent of any agent framework.
