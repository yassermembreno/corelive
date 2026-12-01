import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import {
  adaptContextToInferred,
  assessSemanticCoverage,
} from '../src/reasoning/report-adapter.js';
import type { SemanticFacts } from '../src/tools/semantic-facts-extractor.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { explainFixtureSnapshot } from './helpers/in-memory-repo.js';

function seedFromFixture() {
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
    evidenceRegistry: uniqueEvidence.map((id) => ({ id })),
    authorizedRelations,
    authorizedIds: {
      nodeIds: [...new Set([node.id, ...relations.flatMap((r) => [r.sourceId, r.targetId])])],
      edgeIds: relations.map((r) => r.edgeId),
      evidenceIds: uniqueEvidence,
    },
    edge: relations[0]!,
    nodeEvidenceId: node.evidence[0]!.id,
  };
}

describe('adaptContextToInferred', () => {
  it('maps accepted claims and hypotheses into inferred block', () => {
    const seed = seedFromFixture();
    const ctx = createReasoningContext({
      executionId: 'exec-adapt-ok',
      snapshotId: 'snap_explain',
      observedFacts: seed.observedFacts,
      evidenceRegistry: seed.evidenceRegistry,
      budget: resolveLimits(),
    });

    ctx.getMutable().claims.push({
      findingId: 'rel1',
      finding: {
        kind: 'relation',
        id: 'rel1',
        subjectId: seed.edge.sourceId,
        predicate: 'CALLS',
        objectId: seed.edge.targetId,
        evidenceRefs: [seed.edge.edgeId, ...seed.edge.evidenceIds],
        epistemicStatus: 'fact',
      },
      status: 'Accepted',
      specialistId: 'dependency',
      contributionId: 'c1',
      history: [{ status: 'Accepted', atVersion: 1 }],
      reviewRounds: 0,
    });

    ctx.getMutable().hypotheses.push(
      {
        findingId: 'beh',
        finding: {
          kind: 'hypothesis',
          id: 'beh',
          field: 'behavior',
          text: 'Si la entrada es función la reutiliza; si es true devuelve uno; si no, normaliza con Number y puede fallar en cadenas no numéricas.',
          evidenceRefs: [seed.nodeEvidenceId],
          epistemicStatus: 'hypothesis',
        },
        status: 'Accepted',
        specialistId: 'code',
        contributionId: 'c2',
        history: [{ status: 'Accepted', atVersion: 1 }],
        reviewRounds: 0,
      },
      {
        findingId: 'cons',
        finding: {
          kind: 'hypothesis',
          id: 'cons',
          field: 'consequence',
          text: 'Revisar beta como candidato caller con incertidumbre de alcance.',
          evidenceRefs: [seed.edge.evidenceIds[0]!],
          epistemicStatus: 'hypothesis',
        },
        status: 'Accepted',
        specialistId: 'impact',
        contributionId: 'c3',
        history: [{ status: 'Accepted', atVersion: 1 }],
        reviewRounds: 0,
      },
    );

    const adapted = adaptContextToInferred(ctx, {
      rationale: 'Documented rationale',
      authorizedIds: {
        nodeIds: new Set(seed.authorizedIds.nodeIds),
        edgeIds: new Set(seed.authorizedIds.edgeIds),
        evidenceIds: new Set(seed.authorizedIds.evidenceIds),
      },
      authorizedRelations: seed.authorizedRelations.map((r) => ({
        ...r,
        type: r.type as EdgeType,
      })),
    });

    expect(adapted.inferred?.claims.length).toBeGreaterThan(0);
    expect(adapted.inferred?.behavior?.text).toMatch(/entrada/);
    expect(adapted.inferred?.consequences.length).toBe(1);
    expect(adapted.ledgerSummary.acceptedClaims).toBe(1);
  });

  it('keeps validated claims when hypotheses fail adaptation', () => {
    const seed = seedFromFixture();
    const ctx = createReasoningContext({
      executionId: 'exec-adapt-partial-claims',
      snapshotId: 'snap_explain',
      observedFacts: seed.observedFacts,
      evidenceRegistry: seed.evidenceRegistry,
      budget: resolveLimits(),
    });

    ctx.getMutable().claims.push({
      findingId: 'rel-valid',
      finding: {
        kind: 'relation',
        id: 'rel-valid',
        subjectId: seed.edge.sourceId,
        predicate: 'CALLS',
        objectId: seed.edge.targetId,
        evidenceRefs: [seed.edge.edgeId, ...seed.edge.evidenceIds],
        epistemicStatus: 'fact',
      },
      status: 'Accepted',
      specialistId: 'dependency',
      contributionId: 'c-valid',
      history: [{ status: 'Accepted', atVersion: 1 }],
      reviewRounds: 0,
    });

    ctx.getMutable().hypotheses.push({
      findingId: 'bad-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'bad-behavior',
        field: 'behavior',
        text: 'Texto con referencia no autorizada.',
        evidenceRefs: ['ev_not_in_registry'],
        epistemicStatus: 'hypothesis',
      },
      status: 'Accepted',
      specialistId: 'code',
      contributionId: 'c-bad',
      history: [{ status: 'Accepted', atVersion: 1 }],
      reviewRounds: 0,
    });

    const adapted = adaptContextToInferred(ctx, {
      rationale: null,
      authorizedIds: {
        nodeIds: new Set(seed.authorizedIds.nodeIds),
        edgeIds: new Set(seed.authorizedIds.edgeIds),
        evidenceIds: new Set(seed.authorizedIds.evidenceIds),
      },
      authorizedRelations: seed.authorizedRelations.map((r) => ({
        ...r,
        type: r.type as EdgeType,
      })),
    });

    expect(adapted.inferred?.claims).toHaveLength(1);
    expect(
      adapted.limitations.some((l) => l.code === 'INFERENCE_PARTIAL_ADAPT'),
    ).toBe(true);
  });

  it('records limitations for unmapped accepted fields and invalid adapt', () => {
    const seed = seedFromFixture();
    const ctx = createReasoningContext({
      executionId: 'exec-adapt-partial',
      snapshotId: 'snap_explain',
      observedFacts: seed.observedFacts,
      evidenceRegistry: seed.evidenceRegistry,
      budget: resolveLimits(),
    });

    ctx.getMutable().hypotheses.push({
      findingId: 'unknown-field',
      finding: {
        kind: 'hypothesis',
        id: 'unknown-field',
        field: 'custom' as 'behavior',
        text: 'Campo interno que no se publica en AnalysisReport.',
        evidenceRefs: [seed.nodeEvidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'Accepted',
      specialistId: 'code',
      contributionId: 'cx',
      history: [{ status: 'Accepted', atVersion: 1 }],
      reviewRounds: 0,
    });

    ctx.getMutable().hypotheses.push({
      findingId: 'bad-motivation',
      finding: {
        kind: 'hypothesis',
        id: 'bad-motivation',
        field: 'motivation',
        text: 'Motivación sin evidencia autorizada válida.',
        evidenceRefs: ['ev_not_in_registry'],
        epistemicStatus: 'hypothesis',
      },
      status: 'Accepted',
      specialistId: 'code',
      contributionId: 'cy',
      history: [{ status: 'Accepted', atVersion: 1 }],
      reviewRounds: 0,
    });

    const adapted = adaptContextToInferred(ctx, {
      rationale: null,
      authorizedIds: {
        nodeIds: new Set(seed.authorizedIds.nodeIds),
        edgeIds: new Set(seed.authorizedIds.edgeIds),
        evidenceIds: new Set(seed.authorizedIds.evidenceIds),
      },
      authorizedRelations: seed.authorizedRelations.map((r) => ({
        ...r,
        type: r.type as EdgeType,
      })),
    });

    expect(
      adapted.limitations.some((l) => l.code === 'INTERNAL_FINDINGS_OMITTED'),
    ).toBe(true);
    expect(adapted.ledgerSummary.revisionRequested).toBeGreaterThanOrEqual(0);
  });

  it('flags insufficient semantic coverage without inventing hypotheses', () => {
    expect(assessSemanticCoverage([], null)).toBeNull();

    const facts: SemanticFacts = {
      symbolId: 'n',
      sourceRange: { filePath: 'f.js', startLine: 1 },
      parameters: [{ name: 'val' }],
      branches: [
        {
          kind: 'if',
          conditionText: "typeof val === 'function'",
          startLine: 2,
          endLine: 2,
        },
        {
          kind: 'if',
          conditionText: 'val === true',
          startLine: 3,
          endLine: 3,
        },
      ],
      returns: [
        {
          kind: 'external_call',
          text: 'proxyaddr.compile(val || [])',
          callee: 'proxyaddr.compile',
          startLine: 4,
          endLine: 4,
        },
      ],
      calls: [],
      transformations: [],
      limitations: [],
    };

    const empty = assessSemanticCoverage([], facts);
    expect(empty?.code).toBe('INSUFFICIENT_COVERAGE');

    const thin = assessSemanticCoverage(
      ['La función recibe un parámetro de entrada.'],
      facts,
    );
    expect(thin?.code).toBe('INSUFFICIENT_COVERAGE');

    const onlyExternal = assessSemanticCoverage(
      ['Llamar a la función proxyaddr.compile con el valor de entrada.'],
      facts,
    );
    expect(onlyExternal?.code).toBe('INSUFFICIENT_COVERAGE');

    const covered = assessSemanticCoverage(
      [
        "Si typeof val === 'function' retorna val; si val === true crea una función; delega en proxyaddr.compile con incertidumbre.",
      ],
      facts,
    );
    expect(covered).toBeNull();
  });
});