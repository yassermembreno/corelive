import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import { ContributionMerger } from '../src/reasoning/contribution-merger.js';
import {
  applyReviewDecisionsToContext,
  EvidenceReviewer,
  parseReviewDecisions,
} from '../src/reasoning/specialists/evidence-reviewer.js';
import { ImpactSpecialist } from '../src/reasoning/specialists/impact-specialist.js';
import { CodeSpecialist } from '../src/reasoning/specialists/code-specialist.js';
import { ReasoningSupervisor } from '../src/reasoning/reasoning-supervisor.js';
import { SpecialistRegistry } from '../src/reasoning/specialist-registry.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { silentAnalysisLogger } from '../src/logging.js';
import { SourceEvidenceTool } from '../src/tools/source-evidence-tool.js';
import { queryIncomingByRole } from '../src/tools/incoming-participation.js';
import { DependencyTool } from '../src/tools/dependency-tool.js';
import { makeNode, makeSnapshot } from './helpers/in-memory-repo.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';
import { GraphSource } from '@corelive/domain';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('branch boost coverage', () => {
  it('reviews relation validation failures and provenance ranges', async () => {
    const { seed, context } = (() => {
      const fx = buildSeedFromFixture();
      const ctx = createReasoningContext({
        executionId: 'boost-evidence',
        snapshotId: 'snap',
        observedFacts: fx.observedFacts,
        evidenceRegistry: fx.evidenceRegistry,
        analysisSeed: fx.seed,
        budget: resolveLimits(),
      });
      return { seed: fx.seed, context: ctx };
    })();
    const rel = seed.authorizedRelations[0]!;

    context.getMutable().claims.push(
      {
        findingId: 'missing-ev',
        finding: {
          kind: 'relation',
          id: 'missing-ev',
          subjectId: rel.sourceId,
          predicate: 'CALLS',
          objectId: rel.targetId,
          evidenceRefs: [],
          epistemicStatus: 'fact',
        },
        status: 'Proposed',
        specialistId: 'dependency',
        contributionId: 'c1',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
      {
        findingId: 'bad-range',
        finding: {
          kind: 'relation',
          id: 'bad-range',
          subjectId: rel.sourceId,
          predicate: 'CALLS',
          objectId: rel.targetId,
          evidenceRefs: [rel.edgeId],
          provenance: [
            {
              edgeId: rel.edgeId,
              startLine: 10,
              endLine: 2,
              evidenceId: rel.evidenceIds[0],
            },
          ],
          epistemicStatus: 'fact',
        },
        status: 'Proposed',
        specialistId: 'dependency',
        contributionId: 'c2',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
      {
        findingId: 'mismatch-dir',
        finding: {
          kind: 'relation',
          id: 'mismatch-dir',
          subjectId: rel.targetId,
          predicate: 'CALLS',
          objectId: rel.sourceId,
          evidenceRefs: [rel.edgeId],
          provenance: [{ edgeId: rel.edgeId, evidenceId: rel.evidenceIds[0] }],
          epistemicStatus: 'fact',
        },
        status: 'Proposed',
        specialistId: 'dependency',
        contributionId: 'c3',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
    );

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );
    const decisions = parseReviewDecisions(contribution);
    expect(decisions.find((d) => d.findingId === 'missing-ev')?.status).toBe(
      'RevisionRequested',
    );
    expect(decisions.find((d) => d.findingId === 'bad-range')?.status).toBe(
      'RevisionRequested',
    );
    expect(decisions.find((d) => d.findingId === 'mismatch-dir')?.status).toBe(
      'Rejected',
    );

    const applied = applyReviewDecisionsToContext(
      [...context.view().claims],
      [...context.view().hypotheses],
      decisions,
      'evidence-reviewer',
      1,
      resolveLimits().maxReviewRounds,
    );
    expect(applied.claims.length).toBeGreaterThan(0);
  });

  it('covers impact and code revise paths', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'boost-revise',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });
    context.getMutable().claims.push({
      findingId: 'rel-call',
      finding: {
        kind: 'relation',
        id: 'rel-call',
        subjectId: 'n_b',
        predicate: 'CALLS',
        objectId: 'n_c',
        evidenceRefs: ['e_bc'],
        epistemicStatus: 'fact',
      },
      status: 'Accepted',
      specialistId: 'dependency',
      contributionId: 'c',
      history: [{ status: 'Accepted', atVersion: 1 }],
      reviewRounds: 0,
    });

    const consequence = JSON.stringify({
      claims: [],
      responsibility: null,
      participation: null,
      behavior: null,
      motivation: null,
      consequences: [
        {
          kind: 'hypothesis',
          text: 'Revisar beta: candidato consumer con incertidumbre si cambia la interfaz pública.',
          evidenceRefs: ['e_bc'],
        },
      ],
    });

    const impact = new ImpactSpecialist({
      async complete() {
        return { text: consequence, model: 'fake', latencyMs: 1 };
      },
    });

    const revised = await impact.execute(
      {
        taskId: 'impact-revise',
        kind: 'revise_finding',
        requiredCapabilities: ['impact'],
        targetFindingId: 'impact-consequence-0',
        feedback: 'más detalle',
        dependsOn: [],
      },
      {
        ...context.view(),
        hypotheses: [
          {
            findingId: 'impact-consequence-0',
            finding: {
              kind: 'hypothesis',
              id: 'impact-consequence-0',
              field: 'consequence',
              text: 'texto previo',
              evidenceRefs: ['e_bc'],
              epistemicStatus: 'hypothesis',
            },
            status: 'RevisionRequested',
            specialistId: 'impact',
            contributionId: 'old',
            history: [{ status: 'RevisionRequested', atVersion: 2 }],
            reviewRounds: 1,
            reviewFeedback: 'más detalle',
          },
        ],
      },
    );
    expect(revised.findings.length).toBeGreaterThan(0);

    const codePayload = JSON.stringify({
      claims: [],
      responsibility: null,
      participation: null,
      behavior: {
        kind: 'hypothesis',
        text: 'Describe conversiones de booleanos y números con ramas explícitas en gamma.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
      },
      motivation: null,
      consequences: [],
    });
    const code = await new CodeSpecialist({
      async complete() {
        return { text: codePayload, model: 'fake', latencyMs: 1 };
      },
    }).execute(
      {
        taskId: 'code-revise',
        kind: 'revise_finding',
        requiredCapabilities: ['code'],
        targetFindingId: 'code-behavior',
        feedback: 'expande',
        dependsOn: [],
      },
      {
        ...context.view(),
        hypotheses: [
          {
            findingId: 'code-behavior',
            logicalId: 'code-behavior',
            finding: {
              kind: 'hypothesis',
              id: 'code-behavior',
              field: 'behavior',
              text: 'texto corto previo',
              evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
              epistemicStatus: 'hypothesis',
            },
            status: 'RevisionRequested',
            specialistId: 'code',
            contributionId: 'oldc',
            history: [{ status: 'RevisionRequested', atVersion: 2 }],
            reviewRounds: 1,
            reviewFeedback: 'expande',
          },
        ],
      },
    );
    expect(code.findings[0]?.revisesId).toBe('code-behavior');
  });

  it('supervisor logs skipped tasks with empty registry', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'boost-skip',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    const registry = new SpecialistRegistry();
    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });
    expect(result.finishReason).toBeDefined();
  });

  it('rejects incompatible merge contributions', async () => {
    const { observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'boost-merge',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      budget: resolveLimits(),
    });
    const merger = new ContributionMerger();
    const rejected = merger.mergeSync(context, {
      contributionId: 'bad',
      specialistId: 'dependency',
      snapshotId: 'snap_other',
      basedOnVersion: 0,
      findings: [],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(rejected.ok).toBe(false);
  });

  it('handles unavailable source and isolated incoming walks', async () => {
    const tool = new SourceEvidenceTool();
    const root = mkdtempSync(join(tmpdir(), 'corelive-missing-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      const result = await tool.retrieve({
        snapshot: {
          id: 'snap',
          createdAt: new Date(),
          identity: {
            sourceId: 'src',
            dirty: false,
            contentFingerprint: 'fp_test',
          },
          source: GraphSource.GRAPHIFY,
          nodes: [],
          edges: [],
        },
        filePath: '../outside.ts',
        startLine: 1,
        repositoryRoot: root,
        limits: resolveLimits(),
      });
      expect(result.status).toBe('unavailable');
      expect(result.reason).toMatch(/PATH_ESCAPE|FILE_NOT_FOUND|SNAPSHOT_MISMATCH/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const alone = makeNode('solo', 'solo', 'src/solo.ts');
    const participation = queryIncomingByRole(
      makeSnapshot([alone], []),
      alone.id,
      2,
      [EdgeType.CALLS],
      new DependencyTool(),
    );
    expect(participation.callers).toEqual([]);
    expect(participation.truncated).toBe(false);
    expect(participation.edgeTypesApplied).toContain(EdgeType.CALLS);
  });
});