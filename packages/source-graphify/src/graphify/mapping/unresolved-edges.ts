import type { IndexWarning } from '@corelive/core-engine';
import type { KnowledgeSnapshot } from '@corelive/domain';

const MAX_PER_EDGE_WARNINGS = 50;

export type UnresolvedEdgeStats = {
  droppedCount: number;
  bySourceRelation: Record<string, number>;
  byEdgeType: Record<string, number>;
  missingEndpointSamples: string[];
};

export type PartitionResolvedEdgesResult = {
  snapshot: KnowledgeSnapshot;
  warnings: IndexWarning[];
  stats: UnresolvedEdgeStats;
};

function looksLikeGraphifyRefId(nodeId: string): boolean {
  // Prefixed ids: graphify:ref_node_path / raw: ref_vitest
  return /(^|:)ref_[A-Za-z0-9_./-]+$/.test(nodeId);
}

function sourceRelationOf(edge: KnowledgeSnapshot['edges'][number]): string {
  const meta = edge.metadata as { sourceRelation?: string } | undefined;
  return meta?.sourceRelation ?? edge.type;
}

/**
 * Drop edges whose endpoints are missing from the node set.
 * Does not invent stub nodes. Emits IndexWarning diagnostics.
 */
export function partitionResolvedEdges(
  snapshot: KnowledgeSnapshot,
): PartitionResolvedEdgesResult {
  const nodeIds = new Set(snapshot.nodes.map((n) => n.id));
  const kept: KnowledgeSnapshot['edges'] = [];
  const dropped: KnowledgeSnapshot['edges'] = [];
  const bySourceRelation: Record<string, number> = {};
  const byEdgeType: Record<string, number> = {};
  const missingEndpointSamples = new Set<string>();

  for (const edge of snapshot.edges) {
    const missingSource = !nodeIds.has(edge.source);
    const missingTarget = !nodeIds.has(edge.target);
    if (!missingSource && !missingTarget) {
      kept.push(edge);
      continue;
    }
    dropped.push(edge);
    const rel = sourceRelationOf(edge);
    bySourceRelation[rel] = (bySourceRelation[rel] ?? 0) + 1;
    byEdgeType[edge.type] = (byEdgeType[edge.type] ?? 0) + 1;
    if (missingSource) {
      missingEndpointSamples.add(edge.source);
    }
    if (missingTarget) {
      missingEndpointSamples.add(edge.target);
    }
  }

  const stats: UnresolvedEdgeStats = {
    droppedCount: dropped.length,
    bySourceRelation,
    byEdgeType,
    missingEndpointSamples: [...missingEndpointSamples].sort().slice(0, 20),
  };

  if (dropped.length === 0) {
    return { snapshot, warnings: [], stats };
  }

  const warnings: IndexWarning[] = [
    {
      code: 'UNRESOLVED_EDGE_ENDPOINT',
      message: `Dropped ${dropped.length} edge(s) with missing endpoints (Graphify unresolved refs). Snapshot keeps only a closed subgraph.`,
      details: {
        droppedCount: dropped.length,
        bySourceRelation,
        byEdgeType,
        missingEndpointSamples: stats.missingEndpointSamples,
      },
    },
  ];

  for (const edge of dropped.slice(0, MAX_PER_EDGE_WARNINGS)) {
    const missingSource = !nodeIds.has(edge.source);
    const missingTarget = !nodeIds.has(edge.target);
    const missing = [
      ...(missingSource ? [edge.source] : []),
      ...(missingTarget ? [edge.target] : []),
    ];
    warnings.push({
      code: 'UNRESOLVED_EDGE_ENDPOINT',
      message: `Dropped edge ${edge.id}: missing ${missing.join(', ')}`,
      details: {
        edgeId: edge.id,
        source: edge.source,
        target: edge.target,
        type: edge.type,
        sourceRelation: sourceRelationOf(edge),
        missingEndpoints: missing,
        graphifyRefStyle: missing.some(looksLikeGraphifyRefId),
      },
    });
  }

  if (dropped.length > MAX_PER_EDGE_WARNINGS) {
    warnings.push({
      code: 'UNRESOLVED_EDGE_ENDPOINT',
      message: `…and ${dropped.length - MAX_PER_EDGE_WARNINGS} more unresolved edge(s) omitted from detail list`,
      details: {
        omitted: dropped.length - MAX_PER_EDGE_WARNINGS,
      },
    });
  }

  return {
    snapshot: {
      ...snapshot,
      edges: kept,
    },
    warnings,
    stats,
  };
}
