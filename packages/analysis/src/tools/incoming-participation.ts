import { EdgeType, type KnowledgeSnapshot } from '@corelive/domain';

import {
  DependencyTool,
  type TypedReach,
} from './dependency-tool.js';

export type IncomingParticipation = {
  callers: TypedReach[];
  structuralConsumers: TypedReach[];
  moduleBindings: TypedReach[];
  references: TypedReach[];
  truncated: boolean;
  edgeTypesApplied: EdgeType[];
};

/**
 * Shared incoming neighborhood walk for explain and impact.
 * Walks each EdgeType independently; CONTAINS excluded unless present
 * in edgeTypes and the caller opts in via DependencyTool.includeContains
 * (default: stripped).
 */
export function queryIncomingByRole(
  snapshot: KnowledgeSnapshot,
  nodeId: string,
  maxDepth: number,
  edgeTypes: readonly EdgeType[],
  dependencyTool: DependencyTool,
): IncomingParticipation {
  const walkTypes = edgeTypes.filter((t) => t !== EdgeType.CONTAINS);
  const result = dependencyTool.query(snapshot, nodeId, {
    direction: 'incoming',
    maxDepth,
    edgeTypes: walkTypes,
  });

  const structuralConsumers = result?.byType.get(EdgeType.CALLS) ?? [];
  const moduleBindings = result?.byType.get(EdgeType.IMPORTS) ?? [];
  const references = result?.byType.get(EdgeType.REFERENCES) ?? [];

  return {
    /** Alias of structuralConsumers for explain schema compatibility. */
    callers: structuralConsumers,
    structuralConsumers,
    moduleBindings,
    references,
    truncated: Boolean(result?.truncated),
    edgeTypesApplied: [...(result?.edgeTypesApplied ?? walkTypes)],
  };
}
