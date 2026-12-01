import type { AnalysisSeed } from '../../src/reasoning/types.js';
import { explainFixtureSnapshot } from './in-memory-repo.js';

export function buildSeedFromFixture(operation: 'explain' | 'impact' = 'explain'): {
  seed: AnalysisSeed;
  evidenceRegistry: Array<{ id: string; edgeId?: string }>;
  observedFacts: {
    nodeId: string;
    nodeName: string;
    relations: Array<{
      edgeId: string;
      sourceId: string;
      targetId: string;
      type: string;
      evidenceIds: string[];
    }>;
    evidenceIds: string[];
  };
} {
  const snap = explainFixtureSnapshot();
  const node = snap.nodes.find((n) => n.name === 'gamma')!;
  const incident = snap.edges.filter(
    (e) => e.source === node.id || e.target === node.id,
  );
  const relations = incident.map((e) => ({
    edgeId: e.id,
    sourceId: e.source,
    targetId: e.target,
    type: e.type,
    evidenceIds: e.evidence.map((ev) => ev.id),
  }));
  const evidenceIds = [
    ...node.evidence.map((e) => e.id),
    ...relations.flatMap((r) => r.evidenceIds),
    ...relations.map((r) => r.edgeId),
    node.id,
    ...relations.flatMap((r) => [r.sourceId, r.targetId]),
  ];
  const uniqueEvidence = [...new Set(evidenceIds)];
  const authorizedRelations = relations.map((r) => ({
    edgeId: r.edgeId,
    sourceId: r.sourceId,
    targetId: r.targetId,
    type: r.type,
    evidenceIds: r.evidenceIds,
  }));

  return {
    observedFacts: {
      nodeId: node.id,
      nodeName: node.name,
      relations,
      evidenceIds: uniqueEvidence,
    },
    evidenceRegistry: uniqueEvidence.map((id) => ({
      id,
      edgeId: relations.find((r) => r.edgeId === id || r.evidenceIds.includes(id))
        ?.edgeId,
    })),
    seed: {
      operation,
      symbol: 'gamma',
      rationale: null,
      promptPayload: {
        observed: { node: { id: node.id, name: node.name } },
        authorizedRelations,
      },
      authorizedRelations,
      authorizedIds: {
        nodeIds: [
          ...new Set([
            node.id,
            ...relations.flatMap((r) => [r.sourceId, r.targetId]),
          ]),
        ],
        edgeIds: relations.map((r) => r.edgeId),
        evidenceIds: uniqueEvidence,
      },
      nameById: Object.fromEntries(snap.nodes.map((n) => [n.id, n.name])),
      untrustedSource: {
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 5,
        status: 'verified',
        content: 'export function gamma(x) { if (x) return x; return 0; }',
      },
    },
  };
}