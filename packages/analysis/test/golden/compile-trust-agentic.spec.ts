import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { computeContentFingerprint } from '@corelive/core-engine';
import { GraphSource, NodeType, type KnowledgeSnapshot } from '@corelive/domain';

import { silentAnalysisLogger } from '../../src/logging.js';
import { runAnalysis } from '../../src/run-analysis.js';
import type { LanguageModel } from '../../src/specialist/language-model.js';
import {
  InMemoryGraphRepository,
  makeNode,
  makeSnapshot,
} from '../helpers/in-memory-repo.js';
import { evaluateCompileTrustExplanation } from './explanation-rubric.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(
  join(here, '../fixtures/express-compile-trust.js'),
  'utf8',
);

const COMPLETE_BEHAVIOR =
  "Si typeof val === 'function', retorna val (la misma función). " +
  'Si val === true, retorna una función que siempre es true. ' +
  'Si es número, retorna una función que evalúa i < val. ' +
  'Si es cadena, separa por comas y aplica trim. ' +
  'El caso final delega en proxyaddr.compile(val || []); incertidumbre sobre el contrato externo.';

const COMPLETE_RESPONSIBILITY =
  'Normaliza entradas de confianza heterogéneas (función, true, número o cadena) hacia un evaluador, delegando en proxyaddr.compile cuando corresponde.';

const TRIVIAL_INVOKE =
  'La función compileTrust se invoca con un valor de entrada.';

const INVENTED_RETURN =
  'proxyaddr.compile siempre retorna una función tipada a partir de la entrada.';

async function writeGitRepo(
  files: Record<string, string>,
): Promise<{ root: string; fingerprint: string }> {
  const root = mkdtempSync(join(tmpdir(), 'corelive-compile-trust-'));
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });

  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root });

  const fingerprint = await computeContentFingerprint(root);
  return { root, fingerprint };
}

function compileTrustSnapshot(fingerprint: string): KnowledgeSnapshot {
  const node = makeNode('n_compileTrust', 'compileTrust()', 'lib/utils.js', {
    type: NodeType.FUNCTION,
    location: { filePath: 'lib/utils.js', startLine: 7, endLine: 27 },
  });
  const snap = makeSnapshot([node], [], 'snap_compile_trust');
  return {
    ...snap,
    identity: {
      ...snap.identity,
      contentFingerprint: fingerprint,
    },
    source: GraphSource.GRAPHIFY,
  };
}

function publishedTexts(
  inferred: {
    responsibility: { text: string } | null;
    participation: { text: string } | null;
    behavior: { text: string } | null;
    motivation: { text: string } | null;
    consequences: Array<{ text: string }>;
  } | null,
): string[] {
  if (!inferred) return [];
  return [
    inferred.responsibility?.text,
    inferred.participation?.text,
    inferred.behavior?.text,
    inferred.motivation?.text,
    ...inferred.consequences.map((c) => c.text),
  ].filter((t): t is string => Boolean(t));
}

describe('compileTrust agentic explain (fake models)', () => {
  it('does not publish the incorrect trivial explanation without correction', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      const ev = 'ev_n_compileTrust';
      const model: LanguageModel = {
        async complete() {
          return {
            text: JSON.stringify({
              claims: [],
              responsibility: {
                kind: 'hypothesis',
                text: TRIVIAL_INVOKE,
                evidenceRefs: [ev],
              },
              participation: {
                kind: 'hypothesis',
                text: INVENTED_RETURN,
                evidenceRefs: [ev],
              },
              behavior: {
                kind: 'hypothesis',
                text: TRIVIAL_INVOKE,
                evidenceRefs: [ev],
              },
              motivation: null,
              consequences: [],
            }),
            model: 'fake-bad',
            latencyMs: 1,
            promptTokens: 10,
            completionTokens: 10,
          };
        },
      };

      const result = await runAnalysis(
        { operation: 'explain', symbol: 'compileTrust()', noModel: false },
        {
          graphRepository: new InMemoryGraphRepository(
            compileTrustSnapshot(fingerprint),
          ),
          model,
          logger: silentAnalysisLogger,
          repositoryRoot: root,
          reasoning: 'supervised',
          limits: { maxReviewRounds: 2, maxModelCalls: 8 },
        },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.reasoning?.finishReason).toBeTruthy();
      expect(result.sourceEvidence?.status).toMatch(/verified|partial/);

      const texts = publishedTexts(result.value.inferred);
      expect(texts.some((t) => t.includes(TRIVIAL_INVOKE))).toBe(false);
      expect(texts.some((t) => /siempre retorna una funci[oó]n/i.test(t))).toBe(
        false,
      );

      const rubric = evaluateCompileTrustExplanation(texts);
      // System must not invent the five behaviors when the model failed.
      expect(rubric.pass).toBe(false);

      const codes = result.value.limitations.map((l) => l.code);
      expect(
        codes.some(
          (c) =>
            c === 'INSUFFICIENT_COVERAGE' ||
            c === 'REVIEW_UNRESOLVED' ||
            c === 'BUDGET_EXHAUSTED',
        ),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('publishes a complete explanation and leaves invalid participation null', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      const ev = 'ev_n_compileTrust';
      const model: LanguageModel = {
        async complete({ prompt }) {
          const isRevise = prompt.includes('Feedback del revisor');
          if (isRevise) {
            // Keep participation invalid on every call; do not invent a fix.
            return {
              text: JSON.stringify({
                claims: [],
                responsibility: null,
                participation: {
                  kind: 'hypothesis',
                  text: TRIVIAL_INVOKE,
                  evidenceRefs: [ev],
                },
                behavior: null,
                motivation: null,
                consequences: [],
              }),
              model: 'fake-good-revise',
              latencyMs: 1,
              promptTokens: 10,
              completionTokens: 8,
            };
          }
          return {
            text: JSON.stringify({
              claims: [],
              responsibility: {
                kind: 'hypothesis',
                text: COMPLETE_RESPONSIBILITY,
                evidenceRefs: [ev],
              },
              participation: {
                kind: 'hypothesis',
                text: TRIVIAL_INVOKE,
                evidenceRefs: [ev],
              },
              behavior: {
                kind: 'hypothesis',
                text: COMPLETE_BEHAVIOR,
                evidenceRefs: [ev],
              },
              motivation: null,
              consequences: [],
            }),
            model: 'fake-good',
            latencyMs: 1,
            promptTokens: 12,
            completionTokens: 40,
          };
        },
      };

      const result = await runAnalysis(
        { operation: 'explain', symbol: 'compileTrust()', noModel: false },
        {
          graphRepository: new InMemoryGraphRepository(
            compileTrustSnapshot(fingerprint),
          ),
          model,
          logger: silentAnalysisLogger,
          repositoryRoot: root,
          reasoning: 'supervised',
          limits: { maxReviewRounds: 2, maxModelCalls: 8 },
        },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.reasoning?.finishReason).toBeTruthy();
      expect(result.value.inferred).not.toBeNull();
      expect(result.value.inferred?.claims).toEqual([]);
      expect(result.value.inferred?.participation).toBeNull();
      expect(result.value.inferred?.responsibility?.text).toBe(
        COMPLETE_RESPONSIBILITY,
      );
      expect(result.value.inferred?.behavior?.text).toBe(COMPLETE_BEHAVIOR);

      const texts = publishedTexts(result.value.inferred);
      expect(texts.some((t) => t.includes(TRIVIAL_INVOKE))).toBe(false);

      const rubric = evaluateCompileTrustExplanation(texts);
      expect(rubric.failures).toEqual([]);
      expect(rubric.pass).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
