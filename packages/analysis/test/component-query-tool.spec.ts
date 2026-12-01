import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import { ComponentQueryTool } from '../src/tools/component-query-tool.js';
import {
  InMemoryGraphRepository,
  makeEdge,
  makeNode,
  makeSnapshot,
} from './helpers/in-memory-repo.js';

describe('ComponentQueryTool', () => {
  const primary = makeNode('n_main', 'mainFn', 'src/main.ts', {
    type: NodeType.FUNCTION,
    evidence: [
      {
        id: 'ev_rat',
        source: 'graphify',
        origin: 'Doc rationale: keeps state',
        filePath: 'src/main.ts',
        location: 'L1',
      },
    ],
  });
  const child = makeNode('n_child', 'childFn', 'src/child.ts');
  const duplicate = makeNode('n_dup', 'format', 'src/one.ts');
  const duplicate2 = makeNode('n_dup2', 'format', 'src/two.ts');

  const snapshot = makeSnapshot([primary, child, duplicate, duplicate2], [
      makeEdge('e_contains', EdgeType.CONTAINS, 'n_main', 'n_child'),
      makeEdge('e_call', EdgeType.CALLS, 'n_main', 'n_child'),
      {
        ...makeEdge(
          'e_doc',
          EdgeType.DOCUMENTED_BY,
          'n_main',
          'n_child',
          'src/main.ts',
        ),
        evidence: [
          {
            id: 'ev_doc',
            source: 'graphify',
            origin: 'Design rationale for mainFn',
            filePath: 'src/main.ts',
            location: 'L2',
          },
        ],
      },
    ],
  );

  const repo = new InMemoryGraphRepository(snapshot);
  const tool = new ComponentQueryTool(repo);

  it('returns snapshot not found', async () => {
    const result = await tool.query('mainFn', 'missing-id');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SNAPSHOT_NOT_FOUND');
  });

  it('returns ambiguous and not found symbols', async () => {
    const ambiguous = await tool.query('format');
    expect(ambiguous.ok).toBe(false);
    if (ambiguous.ok) return;
    expect(ambiguous.error.code).toBe('SYMBOL_AMBIGUOUS');

    const missing = await tool.query('does-not-exist');
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error.code).toBe('SYMBOL_NOT_FOUND');
  });

  it('extracts rationale from DOCUMENTS edges', async () => {
    const doc = makeNode('n_doc', 'documented', 'src/doc.ts');
    const snap = makeSnapshot([doc], [
      {
        ...makeEdge('e_docs', EdgeType.DOCUMENTS, doc.id, 'n_child', 'src/doc.ts'),
        evidence: [
          {
            id: 'ev_doc2',
            source: 'graphify',
            origin: 'Architecture note for documented',
            filePath: 'src/doc.ts',
            location: 'L1',
          },
        ],
      },
    ]);
    const result = await new ComponentQueryTool(
      new InMemoryGraphRepository(snap),
    ).query('documented');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rationale).toMatch(/Architecture note/);
  });

  it('extracts rationale from cites metadata', async () => {
    const cited = makeNode('n_cited', 'cited', 'src/cited.ts');
    const edge = {
      ...makeEdge('e_cites', EdgeType.IMPORTS, cited.id, 'n_child'),
      metadata: { sourceRelation: 'cites' },
      evidence: [
        {
          id: 'ev_cites',
          source: 'graphify',
          origin: 'Because this module is central',
          filePath: 'src/cited.ts',
          location: 'L1',
        },
      ],
    };
    const snap = makeSnapshot([primary, child, cited], [edge]);
    const result = await new ComponentQueryTool(new InMemoryGraphRepository(snap)).query(
      'cited',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rationale).toMatch(/central/);
  });

  it('queries a unique symbol with structure and rationale', async () => {
    const result = await tool.query('mainFn');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.node.name).toBe('mainFn');
    expect(result.value.localStructure.length).toBe(1);
    expect(result.value.incidentRelations.length).toBeGreaterThanOrEqual(1);
    expect(result.value.rationale).toMatch(/rationale/i);
    expect(result.value.evidence.length).toBeGreaterThan(0);
  });
});