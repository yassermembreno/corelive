# External index — unresolved Graphify refs

Date: 2026-12-01  
Branch: `feat-graphify-native`  
Case: `corelive index ../express`

## Verdict

`graphify:ref_node_path` is **not** a CoreLive mapping typo. Graphify 0.9.16 (`extract --code-only --no-cluster`) emits edges to `ref_*` targets (and occasional omitted path nodes) **without** corresponding nodes. CoreLive’s canonical validator correctly rejected those dangling endpoints.

## Express reproduction (2026-12-01)

| Metric | Value |
| --- | --- |
| Graphify nodes | 406 |
| Graphify edges | 680 |
| Dangling endpoints | 239 |
| By relation | `imports_from` 234, `imports` 5 |
| `ref_node_path` edges | 21 |
| Top missing | `ref_supertest` (80), `ref_node_assert` (33), `ref_node_path` (21), … |

Also observed non-`ref_*` missing targets (e.g. path-derived ids with no node) — same policy applies.

## Policy

1. Do **not** invent stub nodes or synthetic EXTERNAL edges.
2. After map, **drop** edges whose `source`/`target` ∉ node set.
3. Emit `IndexWarning` `UNRESOLVED_EDGE_ENDPOINT` (summary + per-edge sample).
4. `validate_canonical` remains hard-fail on the closed subgraph.
5. Queries see only persisted valid relations; missing external imports surface as absence (`NO_PATH`), not fake completeness.

## Diagnosis tooling

```bash
corelive index <repo> --keep-extract-on-failure /tmp/corelive-diag
```

On failure, copies Graphify `graph.json` to `/tmp/corelive-diag/graph.json` before temp cleanup. Success path still deletes the extract temp dir.

## Acceptance check

After the drop+warn policy (2026-12-01):

```text
corelive index ../express
Status: INDEXED
Warnings: 52  (summary + 50 samples + omission notice)
Dropped 239 edge(s) … by relation: {"imports_from":234,"imports":5}
```

Unit + CLI e2e (`external-index-e2e`) cover fixture `unresolved-refs/graph.json` (closed snapshot, no `ref_*` edges persisted, `dependencies` query omits dropped targets).
