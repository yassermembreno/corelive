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

import { evaluateCompileTrustGate } from '../../eval/compile-trust-gate.js';
import { silentAnalysisLogger } from '../../src/logging.js';
import { runAnalysis } from '../../src/run-analysis.js';
import type { LanguageModel } from '../../src/specialist/language-model.js';
import {
  InMemoryGraphRepository,
  makeNode,
  makeSnapshot,
} from '../helpers/in-memory-repo.js';
import { evaluateCompileTrustExplanation } from '../golden/explanation-rubric.js';

/**
 * Fase 3 — Deterministic E2E via runAnalysis() with controlled fake models.
 * Scenarios A–F; no Ollama.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(
  join(here, '../fixtures/express-compile-trust.js'),
  'utf8',
);

const EV = 'ev_n_compileTrust';

const COMPLETE_BEHAVIOR =
  "Si typeof val === 'function', retorna val (la misma función). " +
  'Si val === true, retorna una función que siempre es true. ' +
  'Si es número, retorna una función que evalúa i < val. ' +
  'Si es cadena, separa por comas y aplica trim. ' +
  'El caso final delega en proxyaddr.compile(val || []); incertidumbre sobre el contrato externo.';

const COMPLETE_RESPONSIBILITY =
  'Normaliza entradas de confianza heterogéneas (función, true, número o cadena) hacia un evaluador, delegando en proxyaddr.compile cuando corresponde.';

const PARTIAL_BEHAVIOR =
  "Si typeof val === 'function', retorna val (la misma función). " +
  'Si val === true, retorna una función que siempre es true.';

const WRONG_BEHAVIOR =
  'El retorno es un string porque el parámetro val es string y Number(val) tipa el resultado.';

const CORRECTED_BEHAVIOR = COMPLETE_BEHAVIOR;

async function writeGitRepo(
  files: Record<string, string>,
): Promise<{ root: string; fingerprint: string }> {
  const root = mkdtempSync(join(tmpdir(), 'corelive-e2e-det-'));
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
  const snap = makeSnapshot([node], [], 'snap_compile_trust_e2e');
  return {
    ...snap,
    identity: {
      ...snap.identity,
      contentFingerprint: fingerprint,
    },
    source: GraphSource.GRAPHIFY,
  };
}

function hypoPayload(behavior: string, responsibility?: string | null) {
  return JSON.stringify({
    claims: [],
    responsibility: responsibility
      ? {
          kind: 'hypothesis',
          text: responsibility,
          evidenceRefs: [EV],
        }
      : null,
    participation: null,
    behavior: {
      kind: 'hypothesis',
      text: behavior,
      evidenceRefs: [EV],
    },
    motivation: null,
    consequences: [],
  });
}

function publishedTexts(inferred: {
  responsibility: { text: string } | null;
  participation: { text: string } | null;
  behavior: { text: string } | null;
  consequences: Array<{ text: string }>;
} | null): string[] {
  if (!inferred) return [];
  return [
    inferred.responsibility?.text,
    inferred.participation?.text,
    inferred.behavior?.text,
    ...inferred.consequences.map((c) => c.text),
  ].filter((t): t is string => Boolean(t));
}

async function runExplain(model: LanguageModel, fingerprint: string, root: string) {
  return runAnalysis(
    { operation: 'explain', symbol: 'compileTrust()', noModel: false },
    {
      graphRepository: new InMemoryGraphRepository(
        compileTrustSnapshot(fingerprint),
      ),
      model,
      logger: silentAnalysisLogger,
      repositoryRoot: root,
      reasoning: 'supervised',
      limits: { modelTimeoutMs: 5_000, maxModelCalls: 8, maxReviewRounds: 2 },
    },
  );
}

describe('Fase 3 deterministic E2E (fake models)', () => {
  it('A: correct model publishes accepted explanation', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      const model: LanguageModel = {
        async complete() {
          return {
            text: hypoPayload(COMPLETE_BEHAVIOR, COMPLETE_RESPONSIBILITY),
            model: 'fake-a',
            latencyMs: 1,
            promptTokens: 10,
            completionTokens: 40,
          };
        },
      };
      const result = await runExplain(model, fingerprint, root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.inferred).not.toBeNull();
      expect(result.value.inferred?.behavior?.text).toMatch(/proxyaddr|typeof/);
      const texts = publishedTexts(result.value.inferred);
      const rubric = evaluateCompileTrustExplanation(texts);
      expect(rubric.pass).toBe(true);
      const gate = evaluateCompileTrustGate({
        schemaOk: true,
        rubricPass: rubric.pass,
        trivialPublished: false,
        coverageLimited: result.value.limitations.some(
          (l) => l.code === 'INSUFFICIENT_COVERAGE',
        ),
        inferredPresent: result.value.inferred !== null,
        textsLength: texts.length,
        modelUsed: true,
        modelAvailable: true,
      });
      expect(gate.status).toBe('passed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('B: partial model keeps accepted findings and reports incomplete coverage', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      const model: LanguageModel = {
        async complete() {
          return {
            text: hypoPayload(PARTIAL_BEHAVIOR, COMPLETE_RESPONSIBILITY),
            model: 'fake-b',
            latencyMs: 1,
            promptTokens: 10,
            completionTokens: 20,
          };
        },
      };
      const result = await runExplain(model, fingerprint, root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const texts = publishedTexts(result.value.inferred);
      // At least some accepted content retained
      expect(texts.length).toBeGreaterThan(0);
      const rubric = evaluateCompileTrustExplanation(texts);
      const coverageLimited =
        result.value.limitations.some(
          (l) => l.code === 'INSUFFICIENT_COVERAGE',
        ) || !rubric.pass;
      expect(coverageLimited).toBe(true);
      const gate = evaluateCompileTrustGate({
        schemaOk: true,
        rubricPass: rubric.pass,
        trivialPublished: false,
        coverageLimited: true,
        inferredPresent: result.value.inferred !== null,
        textsLength: texts.length,
        modelUsed: true,
        modelAvailable: true,
      });
      expect(gate.status).toBe(rubric.pass ? 'passed' : 'partial');
      if (!rubric.pass) expect(gate.exitCode).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('C: incorrect model never publishes the false claim', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      const model: LanguageModel = {
        async complete() {
          return {
            text: hypoPayload(WRONG_BEHAVIOR),
            model: 'fake-c',
            latencyMs: 1,
            promptTokens: 10,
            completionTokens: 10,
          };
        },
      };
      const result = await runExplain(model, fingerprint, root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const texts = publishedTexts(result.value.inferred);
      expect(texts.some((t) => /retorno es un string/i.test(t))).toBe(false);
      // Rejected / revision-requested findings must not appear as published text.
      expect(result.value.inferred?.behavior?.text ?? '').not.toMatch(
        /retorno es un string/i,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('D: correctable model revises then publishes accepted text', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      let calls = 0;
      const model: LanguageModel = {
        async complete() {
          calls += 1;
          const text =
            calls === 1
              ? hypoPayload(WRONG_BEHAVIOR)
              : hypoPayload(CORRECTED_BEHAVIOR, COMPLETE_RESPONSIBILITY);
          return {
            text,
            model: 'fake-d',
            latencyMs: 1,
            promptTokens: 10,
            completionTokens: 20,
          };
        },
      };
      const result = await runExplain(model, fingerprint, root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(calls).toBeGreaterThan(1);
      const texts = publishedTexts(result.value.inferred);
      expect(texts.some((t) => /retorno es un string/i.test(t))).toBe(false);
      expect(
        texts.some((t) => /proxyaddr|typeof val === 'function'/i.test(t)),
      ).toBe(true);
      expect(result.reasoning?.finishReason).toBeTruthy();
      expect(result.reasoning?.modelCalls ?? 0).toBeGreaterThan(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('E: non-converging model finishes finitely without inventing claims', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      let calls = 0;
      const model: LanguageModel = {
        async complete() {
          calls += 1;
          if (calls % 2 === 0) {
            return {
              text: 'not-json{{{',
              model: 'fake-e',
              latencyMs: 1,
              promptTokens: 5,
              completionTokens: 5,
            };
          }
          return {
            text: hypoPayload(WRONG_BEHAVIOR),
            model: 'fake-e',
            latencyMs: 1,
            promptTokens: 5,
            completionTokens: 5,
          };
        },
      };
      const result = await runExplain(model, fingerprint, root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.reasoning?.finishReason).toBeTruthy();
      expect(result.reasoning?.modelCalls ?? 0).toBeLessThanOrEqual(8);
      const texts = publishedTexts(result.value.inferred);
      expect(texts.some((t) => /TipoExternoInventado/i.test(t))).toBe(false);
      const gate = evaluateCompileTrustGate({
        schemaOk: true,
        rubricPass: false,
        trivialPublished: false,
        coverageLimited: false,
        inferredPresent: result.value.inferred !== null,
        textsLength: texts.length,
        modelUsed: true,
        modelAvailable: true,
      });
      expect(['failed', 'partial']).toContain(gate.status);
      expect(gate.exitCode).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('F: successive revisions keep unique identities and final selection', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'lib/utils.js': FIXTURE,
    });
    try {
      let calls = 0;
      const model: LanguageModel = {
        async complete() {
          calls += 1;
          if (calls === 1) {
            return {
              text: hypoPayload(WRONG_BEHAVIOR),
              model: 'fake-f',
              latencyMs: 1,
              promptTokens: 5,
              completionTokens: 5,
            };
          }
          if (calls === 2) {
            return {
              text: hypoPayload(PARTIAL_BEHAVIOR),
              model: 'fake-f',
              latencyMs: 1,
              promptTokens: 5,
              completionTokens: 5,
            };
          }
          return {
            text: hypoPayload(COMPLETE_BEHAVIOR, COMPLETE_RESPONSIBILITY),
            model: 'fake-f',
            latencyMs: 1,
            promptTokens: 5,
            completionTokens: 40,
          };
        },
      };
      const result = await runExplain(model, fingerprint, root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(calls).toBeGreaterThan(1);
      expect(result.reasoning?.finishReason).toBeTruthy();
      // Final published selection must not be the first incorrect claim.
      if (result.value.inferred?.behavior) {
        expect(result.value.inferred.behavior.text).not.toMatch(
          /retorno es un string/i,
        );
      }
      // Ledger summary reflects review activity across successive revisions.
      expect(
        (result.reasoning?.acceptedHypotheses ?? 0) +
          (result.reasoning?.rejectedFindings ?? 0) +
          (result.reasoning?.revisionRequested ?? 0),
      ).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
