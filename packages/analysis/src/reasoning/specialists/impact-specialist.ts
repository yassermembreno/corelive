import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LanguageModelError,
  LanguageModelTimeoutError,
  type LanguageModel,
} from '../../specialist/language-model.js';
import { parseModelJson } from '../../specialist/output-validator.js';
import { nextVersionedFindingId } from '../reasoning-ledger.js';
import type {
  Specialist,
  SpecialistTask,
} from '../specialist-registry.js';
import type {
  AgentContribution,
  HypothesisFinding,
  ReadonlySharedReasoningContext,
} from '../types.js';
import { estimateTokensFromText } from '../types.js';
import {
  isExcerptEcho,
  isTrivialHypothesisText,
} from './hypothesis-quality.js';

const PROMPT_VERSION = 'v1';
const here = dirname(fileURLToPath(import.meta.url));
const promptsRoot = join(here, '../../../prompts', PROMPT_VERSION);

function loadPrompt(name: string): string {
  return readFileSync(join(promptsRoot, name), 'utf8');
}

/**
 * Impact specialist — consequence hypotheses only.
 * Consumes provisional (Proposed/Revised) structural and functional findings.
 * Never asserts production failures from graph reachability alone.
 * Completion logging is owned by ReasoningSupervisor.
 */
export class ImpactSpecialist implements Specialist {
  readonly id = 'impact';
  readonly capabilities = ['impact'] as const;
  private readonly system = loadPrompt('system.md');
  private readonly impactPrompt = loadPrompt('impact-specialist.md');

  constructor(private readonly model: LanguageModel | null) {}

  canHandle(
    request: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): boolean {
    if (
      request.kind !== 'analyze_impact' &&
      !(
        request.kind === 'revise_finding' &&
        request.requiredCapabilities.includes('impact')
      )
    ) {
      return false;
    }
    const provisionalDeps = context.claims.some(
      (c) =>
        c.finding.kind === 'relation' &&
        (c.status === 'Proposed' ||
          c.status === 'Revised' ||
          c.status === 'Accepted' ||
          c.status === 'UnderReview'),
    );
    const depRan = context.executionState.specialists.some(
      (s) => s.specialistId === 'dependency' && s.status === 'completed',
    );
    return provisionalDeps || depRan;
  }

  async execute(
    task: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): Promise<AgentContribution> {
    const started = Date.now();
    if (!this.model) {
      return this.empty(context, started, 'skipped', 'No language model');
    }
    const seed = context.analysisSeed;
    if (!seed) {
      return this.empty(context, started, 'error', 'Missing analysisSeed');
    }

    const provisional = [...context.claims, ...context.hypotheses].filter(
      (e) =>
        e.status === 'Proposed' ||
        e.status === 'Revised' ||
        e.status === 'Accepted' ||
        e.status === 'UnderReview',
    );

    const priorText =
      task.kind === 'revise_finding' && task.targetFindingId
        ? context.hypotheses.find((h) => h.findingId === task.targetFindingId)
        : undefined;
    const priorSnippet =
      priorText?.finding.kind === 'hypothesis'
        ? `\nTexto previo rechazado (no lo repitas igual):\n${priorText.finding.text}`
        : '';

    const feedbackBlock =
      task.kind === 'revise_finding' && task.feedback
        ? `\n\nFeedback del revisor:\n${task.feedback}${priorSnippet}`
        : '';

    const userPrompt = [
      this.impactPrompt,
      '',
      'Authorized context JSON:',
      JSON.stringify(seed.promptPayload),
      '',
      'Hallazgos provisionales o aceptados de especialistas previos:',
      JSON.stringify(
        provisional.map((e) => ({
          id: e.findingId,
          finding: e.finding,
          status: e.status,
        })),
      ),
      feedbackBlock,
      '',
      'Impact specialist constraints:',
      '- Emit consequence hypotheses only (use consequences array).',
      '- Distinguish structural reachability from confirmed behavior.',
      '- Do NOT claim production failures from graph paths alone.',
      '- Do NOT emit relational claims (claims must be []).',
      '- Cite only authorized evidence ids.',
      '- Write consequence text in Spanish.',
    ].join('\n');

    try {
      const response = await this.model.complete({
        system: this.system,
        prompt: userPrompt,
        timeoutMs: 30_000,
      });
      const estimatedTokens =
        (response.promptTokens ?? estimateTokensFromText(userPrompt)) +
        (response.completionTokens ?? estimateTokensFromText(response.text));

      let raw: unknown;
      try {
        raw = parseModelJson(response.text);
      } catch {
        return this.empty(
          context,
          started,
          'invalid',
          'Model returned non-JSON',
          1,
          estimatedTokens,
        );
      }

      const excerpt = seed.untrustedSource?.content ?? null;
      const findings = this.consequencesFromRaw(raw, task, seed, excerpt);
      const limitations = [
        {
          code: 'PATH_NOT_FAILURE',
          message:
            'Las hipótesis de impacto reflejan candidatos estructurales, no fallos de producción confirmados.',
        },
      ];
      if (findings.length === 0) {
        limitations.push({
          code: 'IMPACT_NO_CONSEQUENCES',
          message:
            'Sin consecuencias defendibles con la evidencia autorizada; no se rellenó responsibility/behavior.',
        });
      }
      return {
        contributionId: randomUUID(),
        specialistId: this.id,
        snapshotId: context.snapshotId,
        basedOnVersion: context.contextVersion,
        originalBasedOnVersion: context.contextVersion,
        findings,
        evidenceRefs: [],
        openQuestions: [],
        limitations,
        execution: {
          status: findings.length > 0 ? 'ok' : 'invalid',
          latencyMs: Date.now() - started,
          modelCalls: 1,
          estimatedTokens,
          message: `promptVersion=${PROMPT_VERSION}`,
        },
      };
    } catch (error) {
      if (error instanceof LanguageModelTimeoutError) {
        return this.empty(context, started, 'timeout', error.message, 1);
      }
      const message =
        error instanceof LanguageModelError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
      return this.empty(context, started, 'error', message, 1);
    }
  }

  private consequencesFromRaw(
    raw: unknown,
    task: SpecialistTask,
    seed: NonNullable<ReadonlySharedReasoningContext['analysisSeed']>,
    excerpt: string | null,
  ): HypothesisFinding[] {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const obj = raw as Record<string, unknown>;
    const allowed = new Set([
      ...seed.authorizedIds.evidenceIds,
      ...seed.authorizedIds.nodeIds,
      ...seed.authorizedIds.edgeIds,
    ]);
    const findings: HypothesisFinding[] = [];
    const list = Array.isArray(obj.consequences) ? obj.consequences : [];
    const reviseTarget =
      task.kind === 'revise_finding' ? task.targetFindingId : undefined;
    // On revise, only emit a replacement for the targeted consequence slot.
    const targetLogical = reviseTarget
      ? reviseTarget.replace(/#\d+$/, '')
      : undefined;

    list.forEach((item, i) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      const h = item as Record<string, unknown>;
      const text = typeof h.text === 'string' ? h.text.trim() : '';
      if (!text) return;
      if (isTrivialHypothesisText(text) || isExcerptEcho(text, excerpt)) {
        return;
      }
      const refs = Array.isArray(h.evidenceRefs)
        ? h.evidenceRefs.filter(
            (r): r is string => typeof r === 'string' && allowed.has(r),
          )
        : [];
      if (refs.length < 1) return;
      const logicalId = `impact-consequence-${i}`;
      if (reviseTarget && targetLogical && logicalId !== targetLogical) {
        return;
      }
      const findingId = reviseTarget
        ? nextVersionedFindingId(logicalId, reviseTarget)
        : nextVersionedFindingId(logicalId);
      findings.push({
        kind: 'hypothesis',
        id: findingId,
        field: 'consequence',
        text,
        evidenceRefs: refs,
        epistemicStatus: 'hypothesis',
        revisesId: reviseTarget,
      });
    });
    return findings;
  }

  private empty(
    context: ReadonlySharedReasoningContext,
    started: number,
    status: AgentContribution['execution']['status'],
    message: string,
    modelCalls = 0,
    estimatedTokens = 0,
  ): AgentContribution {
    return {
      contributionId: randomUUID(),
      specialistId: this.id,
      snapshotId: context.snapshotId,
      basedOnVersion: context.contextVersion,
      originalBasedOnVersion: context.contextVersion,
      findings: [],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [{ code: 'IMPACT_SPECIALIST', message }],
      execution: {
        status,
        latencyMs: Date.now() - started,
        modelCalls,
        estimatedTokens,
        message,
      },
    };
  }
}
