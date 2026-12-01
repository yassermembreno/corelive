import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AnalysisLogger } from '../../logging.js';
import {
  LanguageModelError,
  LanguageModelTimeoutError,
  type LanguageModel,
} from '../../specialist/language-model.js';
import { parseModelJson } from '../../specialist/output-validator.js';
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

const PROMPT_VERSION = 'v1';
const here = dirname(fileURLToPath(import.meta.url));
const promptsRoot = join(here, '../../../prompts', PROMPT_VERSION);

function loadPrompt(name: string): string {
  return readFileSync(join(promptsRoot, name), 'utf8');
}

/**
 * Functional code specialist. May only propose hypotheses — never new edges.
 * Does not retry the same prompt without reviewer feedback.
 */
export class CodeSpecialist implements Specialist {
  readonly id = 'code';
  readonly capabilities = ['code'] as const;
  private readonly system = loadPrompt('system.md');
  private readonly explainPrompt = loadPrompt('explain.md');
  private readonly impactPrompt = loadPrompt('impact.md');

  constructor(
    private readonly model: LanguageModel | null,
    private readonly logger?: AnalysisLogger,
  ) {}

  canHandle(
    request: SpecialistTask,
    _context: ReadonlySharedReasoningContext,
  ): boolean {
    return (
      request.kind === 'analyze_code' ||
      (request.kind === 'revise_finding' &&
        request.requiredCapabilities.includes('code'))
    );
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

    const feedbackBlock =
      task.kind === 'revise_finding' && task.feedback
        ? `\n\nReviewer feedback (address specifically; do not repeat the prior answer unchanged):\n${task.feedback}`
        : '';

    const opPrompt =
      seed.operation === 'impact' ? this.impactPrompt : this.explainPrompt;
    const userPrompt = [
      opPrompt,
      '',
      'Authorized context JSON:',
      JSON.stringify(seed.promptPayload),
      feedbackBlock,
      '',
      'Code specialist constraints:',
      '- Emit ONLY functional hypotheses (responsibility, behavior, participation).',
      '- Do NOT emit relational claims (claims must be []).',
      '- Cite only authorized evidence ids.',
      '- Keep functional statements as hypotheses.',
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
        this.log(context, 'invalid', Date.now() - started);
        return this.empty(
          context,
          started,
          'invalid',
          'Model returned non-JSON',
          1,
          estimatedTokens,
        );
      }

      const findings = this.hypothesesFromRaw(
        raw,
        task,
        seed.authorizedIds.evidenceIds,
        seed.authorizedIds.nodeIds,
      );

      this.log(context, 'ok', Date.now() - started);
      return {
        contributionId: randomUUID(),
        specialistId: this.id,
        snapshotId: context.snapshotId,
        basedOnVersion: context.contextVersion,
        findings,
        evidenceRefs: [],
        openQuestions: [],
        limitations:
          findings.length === 0
            ? [
                {
                  code: 'CODE_SPECIALIST_EMPTY',
                  message: 'No valid functional hypotheses extracted',
                },
              ]
            : [],
        execution: {
          status: findings.length > 0 ? 'ok' : 'invalid',
          latencyMs: Date.now() - started,
          modelCalls: 1,
          estimatedTokens,
        },
      };
    } catch (error) {
      if (error instanceof LanguageModelTimeoutError) {
        this.log(context, 'timeout', Date.now() - started);
        return this.empty(context, started, 'timeout', error.message, 1);
      }
      const message =
        error instanceof LanguageModelError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
      this.log(context, 'error', Date.now() - started);
      return this.empty(context, started, 'error', message, 1);
    }
  }

  private hypothesesFromRaw(
    raw: unknown,
    task: SpecialistTask,
    evidenceIds: string[],
    nodeIds: string[],
    ): HypothesisFinding[] {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return [];
    }
    const obj = raw as Record<string, unknown>;
    const allowed = new Set([...evidenceIds, ...nodeIds]);
    const findings: HypothesisFinding[] = [];

    const takeHypo = (
      field: HypothesisFinding['field'],
      value: unknown,
      idSuffix: string,
    ) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      const h = value as Record<string, unknown>;
      const text = typeof h.text === 'string' ? h.text.trim() : '';
      if (!text) return;
      const refs = Array.isArray(h.evidenceRefs)
        ? h.evidenceRefs.filter(
            (r): r is string => typeof r === 'string' && allowed.has(r),
          )
        : [];
      if (refs.length < 1) return;
      findings.push({
        kind: 'hypothesis',
        id: `code-${idSuffix}`,
        field,
        text,
        evidenceRefs: refs,
        epistemicStatus: 'hypothesis',
        revisesId:
          task.kind === 'revise_finding' ? task.targetFindingId : undefined,
      });
    };

    takeHypo('responsibility', obj.responsibility, 'responsibility');
    takeHypo('participation', obj.participation, 'participation');
    takeHypo('behavior', obj.behavior, 'behavior');
    // motivation only if present and will be validated later against rationale
    takeHypo('motivation', obj.motivation, 'motivation');

    if (Array.isArray(obj.consequences)) {
      obj.consequences.forEach((c, i) => {
        takeHypo('consequence', c, `consequence-${i}`);
      });
    }

    // Explicitly ignore claims — code specialist cannot invent edges.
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
      findings: [],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [{ code: 'CODE_SPECIALIST', message }],
      execution: {
        status,
        latencyMs: Date.now() - started,
        modelCalls,
        estimatedTokens,
        message,
      },
    };
  }

  private log(
    context: ReadonlySharedReasoningContext,
    result: 'ok' | 'invalid' | 'timeout' | 'skipped' | 'error',
    latencyMs: number,
  ): void {
    this.logger?.log({
      operation: context.analysisSeed?.operation ?? 'explain',
      promptVersion: PROMPT_VERSION,
      latencyMs,
      result,
      executionId: context.executionId,
      specialistId: this.id,
      contextVersion: context.contextVersion,
    });
  }
}
