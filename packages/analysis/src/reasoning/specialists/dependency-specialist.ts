import { randomUUID } from 'node:crypto';

import type {
  AgentContribution,
  ReadonlySharedReasoningContext,
  RelationFinding,
  RelationPredicate,
} from '../types.js';
import type {
  Specialist,
  SpecialistTask,
} from '../specialist-registry.js';

const PREDICATES = new Set<RelationPredicate>([
  'CALLS',
  'IMPORTS',
  'REFERENCES',
  'CONTAINS',
]);

function asPredicate(type: string): RelationPredicate | null {
  return PREDICATES.has(type as RelationPredicate)
    ? (type as RelationPredicate)
    : null;
}

/**
 * Deterministic structural specialist — projects authorized graph relations
 * into proposed findings. Never calls a language model.
 */
export class DependencySpecialist implements Specialist {
  readonly id = 'dependency';
  readonly capabilities = ['dependency'] as const;

  canHandle(
    request: SpecialistTask,
    _context: ReadonlySharedReasoningContext,
  ): boolean {
    return (
      request.kind === 'analyze_dependencies' ||
      (request.kind === 'revise_finding' &&
        request.requiredCapabilities.includes('dependency'))
    );
  }

  async execute(
    task: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): Promise<AgentContribution> {
    const started = Date.now();
    const seed = context.analysisSeed;
    const relations =
      seed?.authorizedRelations ??
      context.observedFacts.relations.map((r) => ({
        edgeId: r.edgeId,
        sourceId: r.sourceId,
        targetId: r.targetId,
        type: r.type,
        evidenceIds: r.evidenceIds,
      }));

    const findings: RelationFinding[] = [];
    for (const rel of relations) {
      const predicate = asPredicate(rel.type);
      if (!predicate) continue;

      const evidenceRefs =
        rel.evidenceIds.length > 0
          ? [...rel.evidenceIds]
          : [rel.edgeId];

      findings.push({
        kind: 'relation',
        id: `dep-${rel.edgeId}`,
        subjectId: rel.sourceId,
        predicate,
        objectId: rel.targetId,
        evidenceRefs,
        provenance: [
          {
            edgeId: rel.edgeId,
            evidenceId: rel.evidenceIds[0],
          },
        ],
        epistemicStatus: 'fact',
        revisesId:
          task.kind === 'revise_finding' ? task.targetFindingId : undefined,
      });
    }

    // On revise with feedback, only re-emit the targeted finding if present.
    let selected = findings;
    if (task.kind === 'revise_finding' && task.targetFindingId) {
      const target = findings.find(
        (f) =>
          f.id === task.targetFindingId ||
          `dep-${f.provenance?.[0]?.edgeId}` === task.targetFindingId,
      );
      selected = target
        ? [
            {
              ...target,
              id: `${target.id}-rev`,
              revisesId: task.targetFindingId,
            },
          ]
        : [];
    }

    return {
      contributionId: randomUUID(),
      specialistId: this.id,
      snapshotId: context.snapshotId,
      basedOnVersion: context.contextVersion,
      findings: selected,
      evidenceRefs: selected.flatMap((f) => f.provenance ?? []),
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: Date.now() - started,
        modelCalls: 0,
        estimatedTokens: 0,
        message: task.feedback,
      },
    };
  }
}
