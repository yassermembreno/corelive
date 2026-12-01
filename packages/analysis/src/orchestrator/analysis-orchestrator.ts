import { randomUUID } from 'node:crypto';

import type { QueryError } from '@corelive/core-engine';
import { EdgeType, type KnowledgeSnapshot } from '@corelive/domain';

import {
  assembleContext,
  emptyOutgoingByType,
  type UntrustedSourceExcerpt,
} from '../context/context-assembler.js';
import type { AnalysisRequest } from '../contracts/analysis-request.js';
import type {
  AnalysisReport,
  DerivedBlock,
  Limitation,
  ObservedBlock,
} from '../contracts/analysis-report.js';
import type { AnalysisLimits } from '../contracts/limits.js';
import { DEFAULT_ANALYSIS_EDGE_TYPES } from '../edge-semantics.js';
import type { AnalysisLogger } from '../logging.js';
import {
  adaptContextToInferred,
  type ReasoningAuditSummary,
} from '../reasoning/report-adapter.js';
import { ReasoningSupervisor } from '../reasoning/reasoning-supervisor.js';
import { seedReasoningContext } from '../reasoning/seed-from-assembled.js';
import { SpecialistRegistry } from '../reasoning/specialist-registry.js';
import { CodeSpecialist } from '../reasoning/specialists/code-specialist.js';
import { DependencySpecialist } from '../reasoning/specialists/dependency-specialist.js';
import { EvidenceReviewer } from '../reasoning/specialists/evidence-reviewer.js';
import { ImpactSpecialist } from '../reasoning/specialists/impact-specialist.js';
import { ExplanationSpecialist } from '../specialist/explanation-specialist.js';
import type { LanguageModel } from '../specialist/language-model.js';
import {
  ComponentQueryTool,
  type ComponentQueryResult,
} from '../tools/component-query-tool.js';
import { DependencyTool } from '../tools/dependency-tool.js';
import { queryIncomingByRole } from '../tools/incoming-participation.js';
import {
  SourceEvidenceTool,
  type SourceEvidenceResult,
} from '../tools/source-evidence-tool.js';
import {
  extractSemanticFacts,
  type SemanticFacts,
} from '../tools/semantic-facts-extractor.js';

export type ReasoningMode = 'legacy' | 'supervised';

export type AnalysisDependencies = {
  graphRepository: ConstructorParameters<typeof ComponentQueryTool>[0];
  model?: LanguageModel | null;
  logger?: AnalysisLogger;
  limits?: Partial<AnalysisLimits>;
  /**
   * Explicit checkout root for SourceEvidenceTool.
   * Never inferred from SourceIdentity.repositoryUri or the source catalog.
   */
  repositoryRoot?: string;
  /**
   * `legacy` = single ExplanationSpecialist (comparison baseline).
   * `supervised` = ReasoningSupervisor + specialists (default).
   */
  reasoning?: ReasoningMode;
};

export type AnalysisFailure =
  | QueryError
  | { code: 'INVALID_REQUEST'; message: string };

function toObserved(
  snapshotId: string,
  component: ComponentQueryResult,
): ObservedBlock {
  return {
    snapshotId,
    node: {
      id: component.node.id,
      name: component.node.name,
      type: component.node.type,
      filePath: component.node.location.filePath,
      startLine: component.node.location.startLine,
      endLine: component.node.location.endLine,
    },
    rationale: component.rationale,
    localStructure: component.localStructure,
    incidentRelations: component.incidentRelations,
    evidence: component.evidence,
  };
}

function buildExplainDerived(
  snapshot: KnowledgeSnapshot,
  nodeId: string,
  maxDepth: number,
  edgeTypes: readonly EdgeType[],
  dependencyTool: DependencyTool,
): DerivedBlock {
  const outgoing = dependencyTool.query(snapshot, nodeId, {
    direction: 'outgoing',
    maxDepth,
    edgeTypes,
  });
  const incoming = queryIncomingByRole(
    snapshot,
    nodeId,
    maxDepth,
    edgeTypes,
    dependencyTool,
  );

  const outgoingByType = emptyOutgoingByType(edgeTypes);
  if (outgoing) {
    for (const [type, reaches] of outgoing.byType) {
      outgoingByType[type] = reaches;
    }
  }

  const truncated = Boolean(outgoing?.truncated) || incoming.truncated;
  const edgeTypesApplied = [
    ...new Set([
      ...(outgoing?.edgeTypesApplied ?? edgeTypes),
      ...incoming.edgeTypesApplied,
    ]),
  ];

  return {
    explain: {
      outgoingByType,
      callers: incoming.callers,
      moduleBindings: incoming.moduleBindings,
      references: incoming.references,
      truncated,
      maxDepth,
      edgeTypesApplied,
    },
  };
}

function buildImpactDerived(
  snapshot: KnowledgeSnapshot,
  nodeId: string,
  maxDepth: number,
  edgeTypes: readonly EdgeType[],
  dependencyTool: DependencyTool,
): DerivedBlock {
  const incoming = queryIncomingByRole(
    snapshot,
    nodeId,
    maxDepth,
    edgeTypes,
    dependencyTool,
  );

  return {
    impact: {
      structuralConsumers: incoming.structuralConsumers,
      moduleBindings: incoming.moduleBindings,
      references: incoming.references,
      truncated: incoming.truncated,
      maxDepth,
      direction: 'incoming',
      edgeTypesApplied: incoming.edgeTypesApplied,
    },
  };
}

function baseLimitations(
  operation: 'explain' | 'impact',
  derived: DerivedBlock,
  rationale: string | null,
  includeContains: boolean,
): Limitation[] {
  const limitations: Limitation[] = [
    {
      code: 'PATH_NOT_FAILURE',
      message:
        'A dependency path shows structural reachability, not a confirmed production failure.',
    },
    {
      code: 'TEST_EVIDENCE_UNAVAILABLE',
      message:
        'Graphify 0.9.16 did not emit test-path CALLS in the coverage study; TestEvidenceTool is postponed.',
    },
  ];

  if (rationale === null) {
    limitations.push({
      code: 'RATIONALE_ABSENT',
      message:
        'No explicit documentary rationale found. Motivation cannot be determined from the symbol name.',
    });
  }

  if (derived.explain?.truncated || derived.impact?.truncated) {
    limitations.push({
      code: 'NEIGHBORHOOD_TRUNCATED',
      message: 'Neighborhood walk hit maxDepth with unvisited neighbors remaining.',
    });
  }

  if (includeContains) {
    limitations.push({
      code: 'CONTAINS_INCLUDED',
      message:
        'CONTAINS was explicitly requested; hierarchy edges are not dependency consumers.',
    });
  } else if (operation === 'impact') {
    limitations.push({
      code: 'CONTAINS_EXCLUDED',
      message: 'CONTAINS hierarchy edges are excluded from the impact walk.',
    });
  }

  return limitations;
}

export type AnalysisSuccess = {
  ok: true;
  value: AnalysisReport;
  /** Present when repositoryRoot was provided; never folded into AnalysisReport. */
  sourceEvidence?: SourceEvidenceResult | null;
  /** Supervised-mode audit summary; never folded into AnalysisReport. */
  reasoning?: ReasoningAuditSummary;
};

export class AnalysisOrchestrator {
  private readonly componentTool: ComponentQueryTool;
  private readonly dependencyTool = new DependencyTool();
  private readonly sourceEvidenceTool = new SourceEvidenceTool();
  private readonly specialist: ExplanationSpecialist;
  private readonly limits: AnalysisLimits;
  private readonly logger: AnalysisLogger;
  private readonly reasoningMode: ReasoningMode;

  constructor(
    private readonly deps: AnalysisDependencies,
    limits: AnalysisLimits,
    logger: AnalysisLogger,
  ) {
    this.componentTool = new ComponentQueryTool(deps.graphRepository);
    this.specialist = new ExplanationSpecialist(deps.model ?? null, logger);
    this.limits = limits;
    this.logger = logger;
    this.reasoningMode = deps.reasoning ?? 'supervised';
  }

  async run(
    request: AnalysisRequest,
  ): Promise<AnalysisSuccess | { ok: false; error: AnalysisFailure }> {
    const started = Date.now();
    const component = await this.componentTool.query(
      request.symbol,
      request.snapshotId,
    );
    if (!component.ok) {
      return { ok: false, error: component.error };
    }

    const edgeTypes = request.edgeTypes ?? [...DEFAULT_ANALYSIS_EDGE_TYPES];
    const includeContains = edgeTypes.includes(EdgeType.CONTAINS);
    const maxDepth = request.maxDepth ?? this.limits.maxDepth;
    const snapshot = component.value.snapshot;
    const nodeId = component.value.node.id;
    const node = component.value.node;

    const derived =
      request.operation === 'explain'
        ? buildExplainDerived(
            snapshot,
            nodeId,
            maxDepth,
            edgeTypes,
            this.dependencyTool,
          )
        : buildImpactDerived(
            snapshot,
            nodeId,
            maxDepth,
            edgeTypes,
            this.dependencyTool,
          );

    const observed = toObserved(snapshot.id, component.value);

    let sourceEvidence: SourceEvidenceResult | null = null;
    let untrustedSource: UntrustedSourceExcerpt | null = null;
    let semanticFacts: SemanticFacts | null = null;

    if (this.deps.repositoryRoot) {
      sourceEvidence = await this.sourceEvidenceTool.retrieve({
        snapshot,
        filePath: node.location.filePath,
        startLine: node.location.startLine,
        endLine: node.location.endLine,
        symbolName: node.name,
        nodeType: node.type,
        repositoryRoot: this.deps.repositoryRoot,
        limits: this.limits,
      });
      if (
        (sourceEvidence.status === 'verified' ||
          sourceEvidence.status === 'partial') &&
        sourceEvidence.content
      ) {
        untrustedSource = {
          filePath: sourceEvidence.filePath ?? node.location.filePath,
          startLine: sourceEvidence.startLine,
          endLine: sourceEvidence.endLine,
          status: sourceEvidence.status,
          content: sourceEvidence.content,
          truncated: sourceEvidence.truncated,
        };
        const start =
          sourceEvidence.startLine ?? node.location.startLine ?? 1;
        semanticFacts = extractSemanticFacts({
          symbolId: node.id,
          filePath: sourceEvidence.filePath ?? node.location.filePath,
          content: sourceEvidence.content,
          startLine: start,
          endLine: sourceEvidence.endLine ?? node.location.endLine,
          symbolName: node.name,
          nodeType: node.type,
        });
      }
    }

    const assembled = assembleContext(
      observed,
      derived,
      this.limits,
      untrustedSource,
      semanticFacts,
    );
    const limitations = baseLimitations(
      request.operation,
      assembled.derived,
      assembled.observed.rationale,
      includeContains,
    );

    if (this.reasoningMode === 'legacy') {
      return this.runLegacy({
        request,
        assembled,
        limitations,
        snapshotId: snapshot.id,
        sourceEvidence,
        started,
      });
    }

    return this.runSupervised({
      request,
      assembled,
      limitations,
      snapshotId: snapshot.id,
      sourceEvidence,
      started,
    });
  }

  private async runLegacy(input: {
    request: AnalysisRequest;
    assembled: ReturnType<typeof assembleContext>;
    limitations: Limitation[];
    snapshotId: string;
    sourceEvidence: SourceEvidenceResult | null;
    started: number;
  }): Promise<AnalysisSuccess> {
    const { request, assembled, limitations, snapshotId, sourceEvidence, started } =
      input;
    let inferred = null;
    let modelUsed = false;
    let promptVersion: string | undefined;

    if (!request.noModel) {
      const specialist = await this.specialist.interpret({
        operation: request.operation,
        promptPayload: assembled.promptPayload,
        authorizedIds: assembled.authorizedIds,
        authorizedRelations: assembled.authorizedRelations,
        nameById: assembled.nameById,
        rationale: assembled.observed.rationale,
        timeoutMs: this.limits.modelTimeoutMs,
      });
      inferred = specialist.inferred;
      modelUsed = specialist.modelUsed;
      promptVersion = specialist.promptVersion;
      if (specialist.limitation) {
        limitations.push(specialist.limitation);
      }
    }

    return {
      ok: true,
      value: {
        operation: request.operation,
        snapshotId,
        symbol: request.symbol,
        observed: assembled.observed,
        derived: assembled.derived,
        inferred,
        limitations,
        meta: {
          modelUsed,
          promptVersion,
          latencyMs: Date.now() - started,
        },
      },
      sourceEvidence,
    };
  }

  private async runSupervised(input: {
    request: AnalysisRequest;
    assembled: ReturnType<typeof assembleContext>;
    limitations: Limitation[];
    snapshotId: string;
    sourceEvidence: SourceEvidenceResult | null;
    started: number;
  }): Promise<AnalysisSuccess> {
    const { request, assembled, limitations, snapshotId, sourceEvidence, started } =
      input;

    // Compatibility: --no-model keeps inferred null and skips the language model.
    if (request.noModel) {
      return {
        ok: true,
        value: {
          operation: request.operation,
          snapshotId,
          symbol: request.symbol,
          observed: assembled.observed,
          derived: assembled.derived,
          inferred: null,
          limitations,
          meta: {
            modelUsed: false,
            latencyMs: Date.now() - started,
          },
        },
        sourceEvidence,
      };
    }

    const context = seedReasoningContext({
      snapshotId,
      assembled: {
        ...assembled,
        // Ensure operation matches request for impact seed detection.
        derived:
          request.operation === 'impact'
            ? {
                ...assembled.derived,
                impact:
                  assembled.derived.impact ??
                  ({
                    structuralConsumers: [],
                    moduleBindings: [],
                    references: [],
                    truncated: false,
                    maxDepth: 0,
                    direction: 'incoming' as const,
                    edgeTypesApplied: [],
                  }),
              }
            : assembled.derived,
      },
      limits: this.limits,
      executionId: randomUUID(),
    });

    // Force analysisSeed.operation from the request.
    const mutable = context.getMutable();
    if (mutable.analysisSeed) {
      mutable.analysisSeed = {
        ...mutable.analysisSeed,
        operation: request.operation,
        symbol: request.symbol,
      };
    }

    const registry = new SpecialistRegistry();
    registry.register(new DependencySpecialist());
    registry.register(new CodeSpecialist(this.deps.model ?? null));
    if (request.operation === 'impact') {
      registry.register(new ImpactSpecialist(this.deps.model ?? null));
    }
    registry.register(new EvidenceReviewer());

    const supervisor = new ReasoningSupervisor();
    const supervised = await supervisor.run({
      operation: request.operation,
      noModel: false,
      context,
      registry,
      limits: this.limits,
      logger: this.logger,
    });

    limitations.push(...supervised.limitations);

    const adapted = adaptContextToInferred(context, {
      rationale: assembled.observed.rationale,
      authorizedIds: assembled.authorizedIds,
      authorizedRelations: assembled.authorizedRelations,
    });
    limitations.push(...adapted.limitations);

    const modelUsed = supervised.modelCalls > 0;

    return {
      ok: true,
      value: {
        operation: request.operation,
        snapshotId,
        symbol: request.symbol,
        observed: assembled.observed,
        derived: assembled.derived,
        inferred: adapted.inferred,
        limitations,
        meta: {
          modelUsed,
          promptVersion: modelUsed ? 'v1' : undefined,
          latencyMs: Date.now() - started,
        },
      },
      sourceEvidence,
      reasoning: adapted.ledgerSummary,
    };
  }
}
