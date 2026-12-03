/**
 * Separate Ollama evaluation for compileTrust explain fidelity.
 * Availability of Ollama is NOT a requirement for unit tests.
 *
 * Exit codes:
 *   0 — passed
 *   1 — failed
 *   2 — blocked (Ollama unavailable)
 */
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
import { performance } from 'node:perf_hooks';

import { computeContentFingerprint } from '@corelive/core-engine';
import { GraphSource, NodeType } from '@corelive/domain';

import {
  AnalysisReportSchema,
  limitsFromEnv,
  OllamaAdapter,
  runAnalysis,
  silentAnalysisLogger,
  type LanguageModel,
} from '../src/index.js';
import {
  InMemoryGraphRepository,
  makeNode,
  makeSnapshot,
} from '../test/helpers/in-memory-repo.js';
import { evaluateCompileTrustExplanation } from '../test/golden/explanation-rubric.js';
import { evaluateCompileTrustGate } from './compile-trust-gate.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '../../..');
const reportPath = join(repoRoot, 'eval/reports/compile-trust-agentic.json');
const FIXTURE = readFileSync(
  join(here, '../test/fixtures/express-compile-trust.js'),
  'utf8',
);

async function writeGitRepo(
  files: Record<string, string>,
): Promise<{ root: string; fingerprint: string }> {
  const root = mkdtempSync(join(tmpdir(), 'corelive-ct-eval-'));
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

async function probeOllama(model: LanguageModel): Promise<boolean> {
  try {
    await model.complete({
      system: 'Reply with JSON {"ok":true}',
      prompt: '{"ping":true}',
      // Cold-load of larger local models (e.g. 14B) often exceeds 5s.
      timeoutMs: 120_000,
    });
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<number> {
  const started = performance.now();
  const model = new OllamaAdapter();
  const available = await probeOllama(model);

  if (!available) {
    const blocked = {
      suite: 'compile-trust-agentic',
      status: 'blocked',
      reason:
        'Ollama unavailable or model not reachable. compileTrust agentic evaluation is incomplete — unit tests with fake models remain authoritative for CI.',
      host: process.env.CORELIVE_OLLAMA_HOST ?? 'http://127.0.0.1:11434',
      model: process.env.CORELIVE_MODEL ?? 'llama3.2',
      generatedAt: new Date().toISOString(),
      latencyMs: performance.now() - started,
    };
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(blocked, null, 2));
    console.error(`compileTrust agentic eval BLOCKED → ${reportPath}`);
    return 2;
  }

  const { root, fingerprint } = await writeGitRepo({
    'lib/utils.js': FIXTURE,
  });

  try {
    const node = makeNode('n_compileTrust', 'compileTrust()', 'lib/utils.js', {
      type: NodeType.FUNCTION,
      location: { filePath: 'lib/utils.js', startLine: 7, endLine: 27 },
    });
    const snap = makeSnapshot([node], [], 'snap_compile_trust_eval');
    const snapshot = {
      ...snap,
      identity: {
        ...snap.identity,
        contentFingerprint: fingerprint,
      },
      source: GraphSource.GRAPHIFY,
    };

    const result = await runAnalysis(
      { operation: 'explain', symbol: 'compileTrust()', noModel: false },
      {
        graphRepository: new InMemoryGraphRepository(snapshot),
        model,
        logger: silentAnalysisLogger,
        repositoryRoot: root,
        reasoning: 'supervised',
        limits: {
          modelTimeoutMs: 120_000,
          specialistTimeoutMs: 120_000,
          executionTimeoutMs: 400_000,
          maxModelCalls: 16,
          maxReviewRounds: 3,
          maxEstimatedTokens: 120_000,
          ...limitsFromEnv(),
        },
      },
    );

    if (!result.ok) {
      const failed = {
        suite: 'compile-trust-agentic',
        status: 'failed',
        reason: result.error,
        generatedAt: new Date().toISOString(),
      };
      writeFileSync(reportPath, JSON.stringify(failed, null, 2));
      return 1;
    }

    const report = result.value;
    const schemaOk = AnalysisReportSchema.safeParse(report).success;
    const texts = [
      report.inferred?.responsibility?.text,
      report.inferred?.participation?.text,
      report.inferred?.behavior?.text,
      ...(report.inferred?.consequences.map((c) => c.text) ?? []),
    ].filter((t): t is string => Boolean(t));

    const rubric = evaluateCompileTrustExplanation(texts);
    const trivialPublished = texts.some((t) =>
      /se invoca con (un |una )?(valor|par[aá]metro)/i.test(t),
    );
    const coverageLimited = report.limitations.some(
      (l) => l.code === 'INSUFFICIENT_COVERAGE',
    );

    const gate = evaluateCompileTrustGate({
      schemaOk,
      rubricPass: rubric.pass,
      trivialPublished,
      coverageLimited,
      inferredPresent: report.inferred !== null,
      textsLength: texts.length,
      modelUsed: Boolean(report.meta.modelUsed),
      modelAvailable: true,
    });

    const out = {
      suite: 'compile-trust-agentic',
      status: gate.status,
      generatedAt: new Date().toISOString(),
      latencyMs: performance.now() - started,
      metrics: {
        jsonValid: schemaOk,
        rubricPass: rubric.pass,
        rubricFailures: rubric.failures,
        trivialPublished,
        coverageLimited,
        honestPartial: gate.honestPartial,
        inferredPresent: report.inferred !== null,
        modelUsed: report.meta.modelUsed,
        finishReason: result.reasoning?.finishReason,
        publishedTexts: texts,
      },
      limitations: report.limitations,
    };

    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(out, null, 2));
    console.log(`compileTrust agentic eval ${out.status} → ${reportPath}`);
    console.log(
      `rubricPass=${rubric.pass} trivialPublished=${trivialPublished} coverageLimited=${coverageLimited}`,
    );
    return gate.exitCode;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

process.exitCode = await main();
