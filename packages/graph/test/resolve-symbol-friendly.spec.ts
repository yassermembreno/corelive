import {
  EdgeType,
  GraphSource,
  NodeType,
  type GraphNode,
  type KnowledgeSnapshot,
} from '@corelive/domain';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/resolve-symbol.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../src/resolve-symbol.js')
  >();
  return {
    ...actual,
    resolveSymbol: (
      snapshot: KnowledgeSnapshot,
      symbol: string,
    ): ReturnType<typeof actual.resolveSymbol> => {
      if (symbol === '.trigger()') {
        return {
          status: 'ambiguous',
          candidates: [
            {
              id: 'ghost',
              name: 'Ghost',
              location: { filePath: 'ghost.ts', startLine: 1 },
            },
          ],
        };
      }
      return actual.resolveSymbol(snapshot, symbol);
    },
  };
});

import {
  resolveSymbolFriendly,
  symbolExpansions,
} from '../src/resolve-symbol-friendly.js';
import { resolveSymbol } from '../src/resolve-symbol.js';

function node(id: string, name: string): GraphNode {
  return {
    id,
    name,
    type: NodeType.METHOD,
    metadata: {},
    location: { filePath: `${name}.ts`, startLine: 1 },
    evidence: [],
  };
}

function snapshot(nodes: GraphNode[]): KnowledgeSnapshot {
  return {
    id: 'snap_friendly',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    identity: {
      sourceId: 'src',
      dirty: false,
      contentFingerprint: 'fp',
    },
    source: GraphSource.GRAPHIFY,
    nodes,
    edges: [
      {
        id: 'e1',
        type: EdgeType.CALLS,
        source: 'n_create',
        target: 'n_reserve',
        metadata: {},
        evidence: [],
      },
    ],
  };
}

describe('symbolExpansions', () => {
  it('returns deterministic unique expansions', () => {
    expect(symbolExpansions('reserve')).toEqual([
      'reserve',
      '.reserve',
      'reserve()',
      '.reserve()',
    ]);
    expect(symbolExpansions('reserve')).toEqual(symbolExpansions('  reserve  '));
  });

  it('returns empty for blank input', () => {
    expect(symbolExpansions('   ')).toEqual([]);
  });
});

describe('resolveSymbolFriendly', () => {
  it('skips re-trying the raw symbol among expansions', () => {
    const onlyExpansion = snapshot([node('n_dot_reserve', '.reserve()')]);
    const result = resolveSymbolFriendly(onlyExpansion, '.reserve()');
    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.node.id).toBe('n_dot_reserve');
    }
  });

  const snap = snapshot([
    node('n_create', '.create()'),
    node('n_reserve', '.reserve()'),
    node('n_controller', 'PublicController'),
  ]);

  it('resolves Graphify method shorthand reserve → .reserve()', () => {
    const result = resolveSymbolFriendly(snap, 'reserve');
    expect(result).toEqual({
      status: 'found',
      node: snap.nodes.find((n) => n.id === 'n_reserve'),
    });
  });

  it('resolves create → .create()', () => {
    const result = resolveSymbolFriendly(snap, 'create');
    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.node.name).toBe('.create()');
    }
  });

  it('prefers exact id over expansions', () => {
    const result = resolveSymbolFriendly(snap, 'n_reserve');
    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.node.id).toBe('n_reserve');
    }
  });

  it('treats ties in ambiguous candidate sorting as stable', () => {
    const dup = snapshot([node('n_m', 'Method'), node('n_m2', 'Method')]);
    const result = resolveSymbol(dup, 'Method');
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates.map((c) => c.id)).toEqual(['n_m', 'n_m2']);
    }
  });

  it('returns ambiguous when expansions match multiple nodes', () => {
    const ambiguous = snapshot([
      node('n_foo', 'Foo'),
      node('n_dot_foo', '.Foo()'),
    ]);
    // Input "Foo" matches exact name Foo; not ambiguous via friendly layer.
    expect(resolveSymbolFriendly(ambiguous, 'Foo').status).toBe('found');

    // Bare "Foo" when only .Foo() and Foo() exist without exact Foo:
    const methods = snapshot([
      node('n_a', 'Foo()'),
      node('n_b', '.Foo()'),
    ]);
    const result = resolveSymbolFriendly(methods, 'Foo');
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates.map((c) => c.id).sort()).toEqual(['n_a', 'n_b']);
    }
  });

  it('returns not_found for unknown symbols', () => {
    expect(resolveSymbolFriendly(snap, 'missing').status).toBe('not_found');
  });

  it('collects multiple distinct expansion hits before resolving', () => {
    const multi = snapshot([
      node('n_dot', '.sync()'),
      node('n_plain', 'sync()'),
    ]);
    const result = resolveSymbolFriendly(multi, 'sync');
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates.map((c) => c.id).sort()).toEqual([
        'n_dot',
        'n_plain',
      ]);
    }
  });

  it('ignores ambiguous candidates that are not present in the snapshot', () => {
    const snap = snapshot([node('n_real', 'Real')]);
    expect(resolveSymbolFriendly(snap, 'trigger').status).toBe('not_found');
  });

  it('merges ambiguous matches from expansions', () => {
    const ambiguous = snapshot([
      node('n_a', '.reserve()'),
      node('n_b', '.reserve()'),
    ]);
    const result = resolveSymbolFriendly(ambiguous, 'reserve');
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates.map((c) => c.id).sort()).toEqual([
        'n_a',
        'n_b',
      ]);
    }
  });
});
