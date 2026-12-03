import { describe, expect, it } from 'vitest';

import { ContributionMerger } from '../../src/reasoning/contribution-merger.js';
import { adaptContextToInferred } from '../../src/reasoning/report-adapter.js';
import {
  applyReviewDecision,
  createLedgerEntry,
  markRevised,
  markSuperseded,
} from '../../src/reasoning/reasoning-ledger.js';
import { createReasoningContext } from '../../src/reasoning/shared-reasoning-context.js';
import { applyReviewDecisionsToContext } from '../../src/reasoning/specialists/evidence-reviewer.js';
import type {
  AgentContribution,
  HypothesisFinding,
} from '../../src/reasoning/types.js';
import { resolveLimits } from '../../src/contracts/limits.js';

/**
 * T1 — Unique identity and revision chain.
 *
 * Reproduces the production shape used by CodeSpecialist today:
 * stable field id (`code-behavior`) + revisesId pointing at that same id.
 * Desired invariants require distinct version ids per revision.
 */

function seedContext() {
  return createReasoningContext({
    executionId: 'identity-chain',
    snapshotId: 'snap',
    observedFacts: {
      nodeId: 'n1',
      nodeName: 'compileTrust',
      relations: [],
      evidenceIds: ['ev1', 'n1'],
    },
    evidenceRegistry: [{ id: 'ev1' }, { id: 'n1' }],
    budget: resolveLimits({ maxReviewRounds: 3 }),
  });
}

function hypo(
  id: string,
  text: string,
  revisesId?: string,
): HypothesisFinding {
  return {
    kind: 'hypothesis',
    id,
    field: 'behavior',
    text,
    evidenceRefs: ['ev1'],
    epistemicStatus: 'hypothesis',
    revisesId,
  };
}

function contribution(
  findings: HypothesisFinding[],
  basedOnVersion: number,
  contributionId: string,
): AgentContribution {
  return {
    contributionId,
    specialistId: 'code',
    snapshotId: 'snap',
    basedOnVersion,
    findings,
    evidenceRefs: [],
    openQuestions: [],
    limitations: [],
    execution: {
      status: 'ok',
      latencyMs: 1,
      modelCalls: 1,
      estimatedTokens: 10,
    },
  };
}

function activeByField(ctx: ReturnType<typeof seedContext>, field: string) {
  return ctx
    .getMutable()
    .hypotheses.filter(
      (e) =>
        e.finding.kind === 'hypothesis' &&
        e.finding.field === field &&
        e.status !== 'Superseded' &&
        e.status !== 'Rejected',
    );
}

function hasRevisionCycle(entries: { findingId: string; revisionOf?: string }[]) {
  const byId = new Map(entries.map((e) => [e.findingId, e.revisionOf]));
  for (const start of byId.keys()) {
    const seen = new Set<string>();
    let cur: string | undefined = start;
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = byId.get(cur);
    }
  }
  return false;
}

describe('T1 identity chain through merger + reviewer', () => {
  it('keeps unique version ids and supersedes prior heads across two revisions', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();

    // h1 Proposed — production id shape
    const h1Id = 'code-behavior';
    const m1 = merger.mergeSync(
      ctx,
      contribution(
        [hypo(h1Id, 'Primera afirmacion sobre comportamiento observado.')],
        0,
        'c1',
      ),
    );
    expect(m1.ok).toBe(true);

    // Reviewer: RevisionRequested on h1
    const afterR1 = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: h1Id,
          status: 'RevisionRequested',
          reason: 'Necesita mas detalle de ramas',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      3,
    );
    ctx.getMutable().claims = afterR1.claims;
    ctx.getMutable().hypotheses = afterR1.hypotheses;

    const h1 = ctx.getMutable().hypotheses.find((e) => e.findingId === h1Id)!;
    expect(h1.status).toBe('RevisionRequested');

    // h2 Revised(revisesId=h1) — current specialist reuses the same field id
    const h2Id = 'code-behavior';
    const m2 = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            h2Id,
            'Segunda afirmacion revisada con ramas if/else explicitas.',
            h1Id,
          ),
        ],
        ctx.contextVersion,
        'c2',
      ),
    );
    expect(m2.ok).toBe(true);

    // Desired: each revision has a unique findingId
    const idsAfterH2 = ctx.getMutable().hypotheses.map((e) => e.findingId);
    expect(new Set(idsAfterH2).size).toBe(idsAfterH2.length);

    // Reviewer: RevisionRequested on the active revised head (h2)
    const activeAfterH2 = activeByField(ctx, 'behavior');
    expect(activeAfterH2).toHaveLength(1);
    const head2 = activeAfterH2[0]!;

    const afterR2 = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: head2.findingId,
          status: 'RevisionRequested',
          reason: 'Aun confunde parametro con retorno',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      3,
    );
    ctx.getMutable().claims = afterR2.claims;
    ctx.getMutable().hypotheses = afterR2.hypotheses;

    // h3 Revised(revisesId=h2)
    const h3Id = 'code-behavior';
    const priorHeadId = activeByField(ctx, 'behavior')[0]!.findingId;
    const m3 = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            h3Id,
            'Tercera afirmacion correcta: distingue parametros de retornos.',
            priorHeadId,
          ),
        ],
        ctx.contextVersion,
        'c3',
      ),
    );
    expect(m3.ok).toBe(true);

    const all = ctx.getMutable().hypotheses;
    const uniqueIds = new Set(all.map((e) => e.findingId));
    expect(uniqueIds.size).toBe(all.length);

    // h1 and h2 remain Superseded; h3 is the only active version
    const superseded = all.filter((e) => e.status === 'Superseded');
    expect(superseded.length).toBeGreaterThanOrEqual(2);

    const active = activeByField(ctx, 'behavior');
    expect(active).toHaveLength(1);
    const h3 = active[0]!;

    // Lookup by id retrieves exactly the requested finding
    for (const entry of all) {
      const matches = all.filter((e) => e.findingId === entry.findingId);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toBe(entry);
    }

    // Reviewer must not apply decisions to historical (Superseded) versions
    const historical = superseded[0]!;
    const beforeStatus = historical.status;
    const afterHist = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: historical.findingId,
          status: 'Accepted',
          reason: 'should not apply to superseded',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      3,
    );
    ctx.getMutable().claims = afterHist.claims;
    ctx.getMutable().hypotheses = afterHist.hypotheses;
    const histAfter = ctx
      .getMutable()
      .hypotheses.find(
        (e) =>
          e.findingId === historical.findingId &&
          e.contributionId === historical.contributionId,
      );
    expect(histAfter?.status).toBe(beforeStatus);

    // Accept the active head
    const afterAccept = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: h3.findingId,
          status: 'Accepted',
          reason: 'Correcto y con evidencia',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      3,
    );
    ctx.getMutable().claims = afterAccept.claims;
    ctx.getMutable().hypotheses = afterAccept.hypotheses;

    const accepted = ctx
      .getMutable()
      .hypotheses.filter((e) => e.status === 'Accepted');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.finding.kind).toBe('hypothesis');
    if (accepted[0]!.finding.kind === 'hypothesis') {
      expect(accepted[0]!.finding.text).toContain('Tercera afirmacion');
    }

    // No cycles in revisionOf
    expect(hasRevisionCycle(ctx.getMutable().hypotheses)).toBe(false);

    // ReportAdapter publishes exclusively the accepted current version
    const adapted = adaptContextToInferred(ctx, {
      rationale: null,
      authorizedIds: {
        nodeIds: new Set(['n1']),
        edgeIds: new Set<string>(),
        evidenceIds: new Set(['ev1', 'n1']),
      },
      authorizedRelations: [],
    });
    expect(adapted.inferred?.behavior?.text).toContain('Tercera afirmacion');
    expect(adapted.inferred?.behavior?.text).not.toContain('Primera');
    expect(adapted.inferred?.behavior?.text).not.toContain('Segunda');
  });

  it('helper markRevised must not invent a self-cycle when ids collide', () => {
    const prior = createLedgerEntry({
      finding: hypo('code-behavior', 'v1 text with enough length here.'),
      specialistId: 'code',
      contributionId: 'c1',
      atVersion: 0,
    });
    const revisedFinding = hypo(
      'code-behavior',
      'v2 text with enough length here.',
      'code-behavior',
    );
    const superseded = markSuperseded(prior, 1, 'code', revisedFinding.id);
    expect(superseded.status).toBe('Superseded');

    const revised = markRevised(
      prior,
      revisedFinding,
      'c2',
      'code',
      1,
    );
    // revised.findingId must differ from revisionOf (no 1-cycle)
    expect(revised.findingId).not.toBe(revised.revisionOf);
    expect(revised.revisionOf).toBe(prior.findingId);
  });
});
