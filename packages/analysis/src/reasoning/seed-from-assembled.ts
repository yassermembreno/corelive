import { randomUUID } from 'node:crypto';

import type { AssembledContext } from '../context/context-assembler.js';
import type { AnalysisLimits } from '../contracts/limits.js';
import type { SemanticFacts } from '../tools/semantic-facts-extractor.js';
import type { AnalysisSeed, EvidenceRegistryEntry } from './types.js';
import {
  createReasoningContext,
  type SharedReasoningContext,
} from './shared-reasoning-context.js';

export function seedReasoningContext(input: {
  snapshotId: string;
  assembled: AssembledContext;
  limits: AnalysisLimits;
  executionId?: string;
}): SharedReasoningContext {
  const { assembled, snapshotId, limits } = input;
  const observed = assembled.observed;

  const relations = [
    ...observed.localStructure,
    ...observed.incidentRelations,
  ].map((r) => ({
    edgeId: r.edgeId,
    sourceId: r.sourceId,
    targetId: r.targetId,
    type: String(r.type),
    evidenceIds: r.evidence.map((e) => e.id),
  }));

  const evidenceIds = [
    ...observed.evidence.map((e) => e.id),
    ...relations.flatMap((r) => r.evidenceIds),
    ...relations.map((r) => r.edgeId),
    observed.node.id,
    ...relations.flatMap((r) => [r.sourceId, r.targetId]),
    ...assembled.authorizedIds.nodeIds,
    ...assembled.authorizedIds.edgeIds,
    ...assembled.authorizedIds.evidenceIds,
  ];
  const uniqueEvidence = [...new Set(evidenceIds)];

  const registry: EvidenceRegistryEntry[] = uniqueEvidence.map((id) => {
    const rel = relations.find(
      (r) => r.edgeId === id || r.evidenceIds.includes(id),
    );
    return { id, edgeId: rel?.edgeId };
  });

  const untrusted = assembled.promptPayload.untrustedSource as
    | {
        filePath: string;
        startLine?: number;
        endLine?: number;
        status: 'verified' | 'partial';
        content: string;
        truncated?: boolean;
      }
    | undefined;

  const semanticFactsPayload = assembled.promptPayload.semanticFacts as
    | (SemanticFacts & { notice?: string })
    | undefined;
  const semanticFacts: SemanticFacts | null = semanticFactsPayload
    ? {
        symbolId: semanticFactsPayload.symbolId,
        sourceRange: semanticFactsPayload.sourceRange,
        parameters: semanticFactsPayload.parameters ?? [],
        branches: semanticFactsPayload.branches ?? [],
        returns: semanticFactsPayload.returns ?? [],
        calls: semanticFactsPayload.calls ?? [],
        transformations: semanticFactsPayload.transformations ?? [],
        limitations: semanticFactsPayload.limitations ?? [],
      }
    : null;

  const analysisSeed: AnalysisSeed = {
    operation:
      assembled.derived.impact !== undefined ? 'impact' : 'explain',
    symbol: observed.node.name,
    rationale: observed.rationale,
    promptPayload: assembled.promptPayload,
    authorizedRelations: assembled.authorizedRelations.map((r) => ({
      edgeId: r.edgeId,
      sourceId: r.sourceId,
      targetId: r.targetId,
      type: String(r.type),
      evidenceIds: r.evidenceIds,
    })),
    authorizedIds: {
      nodeIds: [...assembled.authorizedIds.nodeIds],
      edgeIds: [...assembled.authorizedIds.edgeIds],
      evidenceIds: [...assembled.authorizedIds.evidenceIds],
    },
    nameById: Object.fromEntries(assembled.nameById),
    untrustedSource: untrusted?.content
      ? {
          filePath: untrusted.filePath,
          startLine: untrusted.startLine,
          endLine: untrusted.endLine,
          status: untrusted.status,
          content: untrusted.content,
          truncated: untrusted.truncated,
        }
      : null,
    semanticFacts,
  };

  return createReasoningContext({
    executionId: input.executionId ?? randomUUID(),
    snapshotId,
    observedFacts: {
      nodeId: observed.node.id,
      nodeName: observed.node.name,
      relations,
      evidenceIds: uniqueEvidence,
    },
    analysisSeed,
    evidenceRegistry: registry,
    budget: {
      maxModelCalls: limits.maxModelCalls,
      maxEstimatedTokens: limits.maxEstimatedTokens,
      maxReviewRounds: limits.maxReviewRounds,
    },
  });
}
