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
import type { SemanticFacts } from '../../tools/semantic-facts-extractor.js';

const PROMPT_VERSION = 'v1';
const here = dirname(fileURLToPath(import.meta.url));
const promptsRoot = join(here, '../../../prompts', PROMPT_VERSION);

function loadPrompt(name: string): string {
  return readFileSync(join(promptsRoot, name), 'utf8');
}

/**
 * Functional code specialist. May only propose hypotheses — never new edges.
 * Does not retry the same prompt without reviewer feedback.
 * Completion logging is owned by ReasoningSupervisor.
 */
export class CodeSpecialist implements Specialist {
  readonly id = 'code';
  readonly capabilities = ['code'] as const;
  private readonly system = loadPrompt('system.md');
  private readonly codePrompt = loadPrompt('code.md');

  constructor(private readonly model: LanguageModel | null) {}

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

    const priorText =
      task.kind === 'revise_finding' && task.targetFindingId
        ? context.hypotheses.find((h) => h.findingId === task.targetFindingId)
        : undefined;
    const priorSnippet =
      priorText?.finding.kind === 'hypothesis'
        ? `\nPrior rejected text (do not repeat unchanged):\n${priorText.finding.text}`
        : '';

    const feedbackBlock =
      task.kind === 'revise_finding' && task.feedback
        ? `\n\nFeedback del revisor (corrige específicamente; no repitas la respuesta anterior):\n${task.feedback}${priorSnippet}`
        : '';

    const userPrompt = [
      this.codePrompt,
      '',
      'Authorized context JSON:',
      JSON.stringify(seed.promptPayload),
      seed.semanticFacts
        ? `\nSemanticFacts (contraste obligatorio parámetros≠retornos):\n${JSON.stringify(seed.semanticFacts)}`
        : '',
      feedbackBlock,
      '',
      'Code specialist constraints:',
      '- Emit ONLY functional hypotheses (responsibility, behavior, participation).',
      '- Do NOT emit relational claims (claims must be []).',
      '- consequences must be [].',
      '- Cite only authorized evidence ids.',
      '- Keep functional statements as hypotheses.',
      '- Write hypothesis text in Spanish.',
      '- Contrast semanticFacts.parameters vs .returns vs .branches; no input/return confusion.',
      '- responsibility: concrete functional purpose, not an argument inventory.',
      '- behavior: synthesize important AST branches/returns; do not merely say it receives a parameter.',
      '- Distinguish the main function return from nested/external dependency results.',
      '- participation: null when no justified interaction/relation exists.',
      '- Do not invent undemonstrated return types for external calls.',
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
      let findings = this.hypothesesFromRaw(
        raw,
        task,
        seed.authorizedIds.evidenceIds,
        seed.authorizedIds.nodeIds,
        excerpt,
        seed.semanticFacts ?? null,
      );

      // Identical revise text is not a useful substitution.
      if (
        task.kind === 'revise_finding' &&
        priorText?.finding.kind === 'hypothesis'
      ) {
        const priorNorm = priorText.finding.text
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        findings = findings.filter((f) => {
          if (f.kind !== 'hypothesis') return true;
          const next = f.text.replace(/\s+/g, ' ').trim().toLowerCase();
          return next !== priorNorm;
        });
      }

      const empty =
        findings.length === 0
          ? [
              {
                code:
                  task.kind === 'revise_finding'
                    ? 'CODE_SPECIALIST_UNCHANGED'
                    : 'CODE_SPECIALIST_EMPTY',
                message:
                  task.kind === 'revise_finding'
                    ? 'Revise produced empty or unchanged hypothesis text'
                    : 'No valid functional hypotheses extracted',
              },
            ]
          : [];

      return {
        contributionId: randomUUID(),
        specialistId: this.id,
        snapshotId: context.snapshotId,
        basedOnVersion: context.contextVersion,
        originalBasedOnVersion: context.contextVersion,
        findings,
        evidenceRefs: [],
        openQuestions: [],
        limitations: empty,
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

  private hypothesesFromRaw(
    raw: unknown,
    task: SpecialistTask,
    evidenceIds: string[],
    nodeIds: string[],
    _excerpt: string | null,
    _semanticFacts: SemanticFacts | null,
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
      const findingId = `code-${idSuffix}`;
      // On revise_finding, only emit the targeted field — attaching revisesId of
      // the target to sibling fields would supersede the wrong ledger row.
      if (
        task.kind === 'revise_finding' &&
        task.targetFindingId != null &&
        task.targetFindingId !== findingId
      ) {
        return;
      }
      // Explicit null is intentional (e.g. participation: null).
      if (value === null || value === undefined) return;
      if (typeof value !== 'object' || Array.isArray(value)) return;
      const h = value as Record<string, unknown>;
      const text = typeof h.text === 'string' ? h.text.trim() : '';
      // Empty text is not a correctable finding.
      if (!text) return;
      // Filter unauthorized refs; keep the finding even with empty refs so the
      // Evidence Reviewer can request a citation via RevisionRequested feedback
      // instead of silently dropping invalid-but-correctable output.
      const refs = Array.isArray(h.evidenceRefs)
        ? h.evidenceRefs.filter(
            (r): r is string => typeof r === 'string' && allowed.has(r),
          )
        : [];
      findings.push({
        kind: 'hypothesis',
        id: findingId,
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
    takeHypo('motivation', obj.motivation, 'motivation');

    // Code specialist ignores consequences and claims.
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
}
