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
import { publishableEntries } from '../reasoning-ledger.js';

const PROMPT_VERSION = 'v1';
const here = dirname(fileURLToPath(import.meta.url));
const promptsRoot = join(here, '../../../prompts', PROMPT_VERSION);

function loadPrompt(name: string): string {
  return readFileSync(join(promptsRoot, name), 'utf8');
}

/**
 * Impact specialist — consequence hypotheses only.
 * Requires accepted dependency (and preferably code) findings.
 * Never asserts production failures from graph reachability alone.
 */
export class ImpactSpecialist implements Specialist {
  readonly id = 'impact';
  readonly capabilities = ['impact'] as const;
  private readonly system = loadPrompt('system.md');
  private readonly impactPrompt = loadPrompt('impact.md');

  constructor(
    private readonly model: LanguageModel | null,
    private readonly logger?: AnalysisLogger,
  ) {}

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
    const acceptedDeps = publishableEntries(context.claims).length > 0;
    const depRan = context.executionState.specialists.some(
      (s) => s.specialistId === 'dependency' && s.status === 'completed',
    );
    return acceptedDeps || depRan;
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

    const accepted = publishableEntries([
      ...context.claims,
      ...context.hypotheses,
    ]);
    const feedbackBlock =
      task.kind === 'revise_finding' && task.feedback
        ? `\n\nReviewer feedback:\n${task.feedback}`
        : '';

    const userPrompt = [
      this.impactPrompt,
      '',
      'Authorized context JSON:',
      JSON.stringify(seed.promptPayload),
      '',
      'Accepted findings from prior specialists:',
      JSON.stringify(
        accepted.map((e) => ({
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

      const findings = this.consequencesFromRaw(raw, task, seed);
      this.log(context, 'ok', Date.now() - started);
      return {
        contributionId: randomUUID(),
        specialistId: this.id,
        snapshotId: context.snapshotId,
        basedOnVersion: context.contextVersion,
        findings,
        evidenceRefs: [],
        openQuestions: [],
        limitations: [
          {
            code: 'PATH_NOT_FAILURE',
            message:
              'Impact hypotheses reflect structural candidates, not confirmed production failures.',
          },
        ],
        execution: {
          status: 'ok',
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

  private consequencesFromRaw(
    raw: unknown,
    task: SpecialistTask,
    seed: NonNullable<ReadonlySharedReasoningContext['analysisSeed']>,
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
    list.forEach((item, i) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      const h = item as Record<string, unknown>;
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
        id: `impact-consequence-${i}`,
        field: 'consequence',
        text,
        evidenceRefs: refs,
        epistemicStatus: 'hypothesis',
        revisesId:
          task.kind === 'revise_finding' ? task.targetFindingId : undefined,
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

  private log(
    context: ReadonlySharedReasoningContext,
    result: 'ok' | 'invalid' | 'timeout' | 'skipped' | 'error',
    latencyMs: number,
  ): void {
    this.logger?.log({
      operation: 'impact',
      promptVersion: PROMPT_VERSION,
      latencyMs,
      result,
      executionId: context.executionId,
      specialistId: this.id,
      contextVersion: context.contextVersion,
    });
  }
}
