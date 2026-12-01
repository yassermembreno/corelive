import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../src/contracts/limits.js';
import {
  EvidenceReviewer,
  parseReviewDecisions,
} from '../src/reasoning/specialists/evidence-reviewer.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

describe('EvidenceReviewer without analysisSeed', () => {
  it('builds authorized ids from observed facts when seed is absent', async () => {
    const fx = buildSeedFromFixture();
    const rel = fx.seed.authorizedRelations.find((r) => r.type === 'CALLS')!;
    const context = createReasoningContext({
      executionId: 'no-seed',
      snapshotId: 'snap',
      observedFacts: fx.observedFacts,
      evidenceRegistry: fx.evidenceRegistry,
      budget: resolveLimits(),
    });

    context.getMutable().claims.push({
      findingId: 'rel-no-seed',
      finding: {
        kind: 'relation',
        id: 'rel-no-seed',
        subjectId: rel.sourceId,
        predicate: 'CALLS',
        objectId: rel.targetId,
        evidenceRefs: [rel.edgeId, ...rel.evidenceIds],
        provenance: [
          {
            edgeId: rel.edgeId,
            evidenceId: rel.evidenceIds[0],
          },
        ],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'c1',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(parseReviewDecisions(contribution)[0]?.status).toBe('Accepted');
  });
});