# Semantic fidelity hardening

Date: 2026-12-01  
Branch: `feat-graphify-native`  
Scope: Structured relational claims vs graph — relational prose derived from verified claims

## Guarantees

CoreLive **certifies** structured `claims` against authorized graph relations via a **single shared validator** (`validateClaimsAgainstGraph`), used by runtime (`validateInferred`) and eval (`checkClaimFidelity`):

- Direction (`subjectId` = edge source, `objectId` = edge target)
- Edge type (`CALLS` | `IMPORTS` | `REFERENCES` | `CONTAINS`)
- `evidenceRefs.length >= 1` on every claim
- Claim evidence must be the relation’s `edgeId` or an `evidenceId` linked to that edge — never node-only evidence or another edge’s evidence
- Non-null hypotheses require `evidenceRefs.length >= 1`
- Citing an edge (or edge-linked evidence) without a covering claim is rejected

After claims validate, **relational report prose is generated from those claims** (`applyClaimDerivedNarrative`):

- `participation` becomes deterministic text like `beta CALLS gamma` (names from observed/derived context; fallback to id)
- `evidenceRefs` on participation = union of claim refs
- `behavior` is set to `null` when claims exist (avoids free-text inversion)
- `responsibility` / `motivation` / `consequences` remain model output (not relationally certified)

## Limitations (explicit)

| Not guaranteed | Why |
| --- | --- |
| Full free-text fidelity on non-relational fields | responsibility / consequences are still model prose |
| Paraphrase / NLP entailment | No language model judges narrative against the graph |
| `claimFidelity = true` ⇒ whole explanation faithful | Metrics are separated; claim fidelity ≠ narrative fidelity for non-relational fields |

## Before (false PASS)

Prior agentic report (2026-11-21T23:46:15Z) marked `passed` while narrative said *"gamma calls beta"* against graph `beta -CALLS-> gamma`, because only JSON + id membership were checked. Later, node evidence could still back a claim if it was merely “authorized.”

## After — validation rules

1. Hypotheses without evidence → reject  
2. Claim with empty `evidenceRefs` → reject  
3. Claim evidence belonging to another edge → reject  
4. Claim backed only by node evidence → reject  
5. Ambiguous `evidenceId` (multiple edges) without disambiguating claim → reject  
6. Inverted relation claim → reject  
7. `IMPORTS` / `REFERENCES` claimed as `CALLS` → reject  
8. Non-relational narrative + node evidence, no claims → **accept** (unverified interpretation; narrative untouched)  
9. Correct claims + inverted LLM participation/behavior → claims accept; **participation rewritten from claims; behavior cleared**

## Evaluation metrics (agentic)

| Metric | Meaning |
| --- | --- |
| `claimFidelity` | Structured claims vs graph (same helper as runtime) |
| `narrativeHeuristicChecks` | Limited name-based free-text signals (not a guarantee) |
| `evidenceCoverage` | Share of non-null hypotheses with ≥1 evidence ref |

Fixture-specific `gamma`/`beta` regex is **not** a general pass criterion.

## How to re-run

```bash
pnpm --filter @corelive/analysis test
pnpm --filter @corelive/analysis eval
CORELIVE_MODEL=llama3.2 pnpm --filter @corelive/analysis eval:model
pnpm --filter @corelive/cli run test:e2e
```

## Results (2026-12-01)

| Suite | Result |
| --- | --- |
| Unit (`semantic-fidelity` + analysis) | 34 passed |
| Deterministic eval (13) | 13/13 |
| Agentic Ollama (`llama3.2`) | passed — `claimFidelity=true`, `evidenceCoverage=1`, participation=`beta CALLS gamma` (claim-derived) |
| CLI e2e (phase0/1/2) | 6 passed |

Blockers: none in this environment.
