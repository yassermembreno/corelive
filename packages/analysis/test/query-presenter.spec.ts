import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';
import type { NeighborHit, PathResult } from '@corelive/graph';

import {
  edgeSummary,
  presentDependencies,
  presentDependents,
  presentEvidence,
  presentPath,
  presentWhoCalls,
} from '../src/present/query-presenter.js';
import { makeEdge, makeNode } from './helpers/in-memory-repo.js';

function neighbor(
  nodeName: string,
  nodeId: string,
  edgeType: EdgeType,
): NeighborHit {
  return {
    node: makeNode(nodeId, nodeName, `src/${nodeName}.ts`, {
      location: { filePath: `src/${nodeName}.ts`, startLine: 1, endLine: 2 },
    }),
    edge: makeEdge(`e_${nodeId}`, edgeType, 'src', nodeId),
  };
}

describe('query presenter', () => {
  const symbol = makeNode('n_gamma', 'gamma', 'src/gamma.ts', {
    type: NodeType.FUNCTION,
    location: { filePath: 'src/gamma.ts', startLine: 1, endLine: 5 },
  });

  it('presents who-calls with empty and populated hits', () => {
    const empty = presentWhoCalls(symbol, []);
    expect(empty).toMatch(/Quién llama a gamma/);
    expect(empty).toMatch(/No se identificaron llamadas/);

    const filled = presentWhoCalls(symbol, [neighbor('beta', 'n_beta', EdgeType.CALLS)], {
      debug: true,
    });
    expect(filled).toMatch(/Llamadores:/);
    expect(filled).toMatch(/beta/);
    expect(filled).toMatch(/Id: n_gamma/);
  });

  it('presents dependencies and dependents', () => {
    const deps = presentDependencies(symbol, [
      neighbor('helper', 'n_h', EdgeType.IMPORTS),
    ]);
    expect(deps).toMatch(/Dependencias de gamma/);

    const dependents = presentDependents(symbol, []);
    expect(dependents).toMatch(/Dependientes de gamma/);
    expect(dependents).toMatch(/No se identificaron dependientes/);
  });

  it('presents path outcomes', () => {
    const from = makeNode('n_a', 'alpha', 'src/a.ts');
    const to = makeNode('n_b', 'beta', 'src/b.ts');

    const noPath: PathResult = { status: 'no_path', reason: 'NO_PATH' };
    const missing = presentPath(from, to, noPath, { debug: true });
    expect(missing).toMatch(/No hay un camino dirigido/);
    expect(missing).toMatch(/Id origen/);

    const maxDepth: PathResult = { status: 'no_path', reason: 'MAX_DEPTH_REACHED' };
    expect(presentPath(from, to, maxDepth)).toMatch(/profundidad máxima/);

    const found: PathResult = {
      status: 'found',
      nodes: [from, to],
      edges: [makeEdge('e_ab', EdgeType.CALLS, from.id, to.id)],
    };
    const ok = presentPath(from, to, found);
    expect(ok).toMatch(/existe un recorrido estructural/);
    expect(ok).toMatch(/llamada estructural/);
  });

  it('presents evidence with incident edges and source excerpt', () => {
    const edge = makeEdge('e_call', EdgeType.CALLS, 'n_a', symbol.id);
    const evidence = {
      node: symbol,
      nodeEvidence: symbol.evidence,
      incidentEdges: [{ edge, evidence: edge.evidence }],
    };
    const nameById = new Map([
      [symbol.id, symbol.name],
      ['n_a', 'alpha'],
    ]);

    const basic = presentEvidence(evidence, {}, nameById);
    expect(basic).toMatch(/Evidencia de gamma/);
    expect(basic).toMatch(/alpha.*llamada estructural.*gamma/);

    const withSource = presentEvidence(evidence, {
      sourceEvidence: {
        status: 'verified',
        snapshotId: 'snap_explain',
        content: 'function gamma() {}',
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 1,
        resolvedViaAst: true,
      },
    });
    expect(withSource).toMatch(/Código fuente \(verified, AST\)/);
    expect(withSource).toMatch(/function gamma/);

    const unavailable = presentEvidence(evidence, {
      sourceEvidence: {
        status: 'unavailable',
        snapshotId: 'snap_explain',
        reason: 'missing file',
      },
    });
    expect(unavailable).toMatch(/Código fuente no disponible: missing file/);

    const partialNoContent = presentEvidence(evidence, {
      sourceEvidence: {
        status: 'partial',
        snapshotId: 'snap_explain',
        filePath: 'src/gamma.ts',
        startLine: 1,
        reason: 'truncated',
      },
    });
    expect(partialNoContent).not.toContain('```');

    const noNodeEvidence = presentEvidence(
      { ...evidence, nodeEvidence: [], incidentEdges: [] },
      { debug: true },
    );
    expect(noNodeEvidence).toMatch(/\(ninguna\)/);
  });

  it('dedupes duplicate incident edges and summarizes edges', () => {
    const edge = makeEdge('e_dup', EdgeType.IMPORTS, 'n_a', symbol.id);
    const dupEvidence = {
      node: symbol,
      nodeEvidence: [],
      incidentEdges: [
        { edge, evidence: edge.evidence },
        { edge, evidence: edge.evidence },
      ],
    };
    const text = presentEvidence(dupEvidence);
    const matches = text.match(/importación/g) ?? [];
    expect(matches.length).toBe(1);

    expect(edgeSummary(edge)).toEqual({
      id: edge.id,
      type: edge.type,
      source: edge.source,
      target: edge.target,
    });
  });
});