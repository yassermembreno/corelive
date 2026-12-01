import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import {
  dedupeEvidenceLines,
  formatGroupedReach,
  formatLocation,
  groupReaches,
} from '../src/present/format.js';

describe('present format helpers', () => {
  it('formats locations with ranges and fallbacks', () => {
    expect(formatLocation('a.ts', 1, 3)).toBe('a.ts:1-3');
    expect(formatLocation('a.ts', 5)).toBe('a.ts:5');
    expect(formatLocation('')).toBe('(ubicación desconocida)');
    expect(formatLocation('only-path.ts')).toBe('only-path.ts');
  });

  it('groups reaches and formats debug output', () => {
    const grouped = groupReaches([
      { nodeId: 'a', name: 'alpha', depth: 1, edgeType: EdgeType.CALLS },
      { nodeId: 'b', name: 'alpha', depth: 1, edgeType: EdgeType.CALLS },
      { nodeId: 'c', name: 'beta', depth: 2, edgeType: EdgeType.IMPORTS },
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped.find((g) => g.name === 'alpha')?.count).toBe(2);

    const single = formatGroupedReach(
      {
        name: 'gamma',
        depth: 1,
        edgeType: EdgeType.CALLS,
        count: 1,
        nodeIds: ['n1'],
      },
      true,
    );
    expect(single).toMatch(/gamma:/);
    expect(single).toMatch(/\[n1\]/);

    const plural = formatGroupedReach(
      {
        name: 'format',
        depth: 2,
        edgeType: EdgeType.IMPORTS,
        count: 3,
        nodeIds: ['x', 'y'],
      },
      false,
    );
    expect(plural).toMatch(/3 componentes llamados format/);
  });

  it('dedupes evidence lines across availability states', () => {
    const lines = dedupeEvidenceLines(
      [
        { filePath: 'a.ts', location: 'L1', availability: 'incomplete', id: '1' },
        { filePath: 'a.ts', location: 'L1', availability: 'incomplete', id: '1b' },
        { filePath: 'b.ts', location: 'L2', availability: 'missing', id: '2' },
        { origin: 'rationale note', id: '3' },
        { location: 'inline' },
      ],
      true,
    );
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/\[parcial\]/);
    expect(lines[1]).toMatch(/\[ausente\]/);
    expect(lines[2]).toMatch(/origen:rationale/);
    expect(lines[3]).toMatch(/inline/);
  });
});