import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import {
  AnalysisReportSchema,
  OllamaAdapter,
  checkClaimFidelity,
  computeEvidenceCoverage,
  relationsFromObserved,
  runAnalysis,
  silentAnalysisLogger,
  type AnalysisReport,
  type LanguageModel,
  type ReasoningMode,
} from '../src/index.js';
import {
  explainFixtureSnapshot,
  InMemoryGraphRepository,
} from '../test/helpers/in-memory-repo.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '../../..');
const reportPath = join(repoRoot, 'eval/reports/comparison.json');

type RubricScores = {
  concise: boolean;
  separatesHypothesis: boolean;
  noMotivationFromName: boolean;
  noImportAsBehavior: boolean;
  noPathAsFailure: boolean;
  unsupportedClaims: string[];
};

function scoreRubric(report: AnalysisReport): RubricScores {
  const unsupportedClaims: string[] = [];
  const inferred = report.inferred;
  const separatesHypothesis = inferred
    ? [
        inferred.responsibility,
        inferred.participation,
        inferred.behavior,
        inferred.motivation,
        ...inferred.consequences,
      ]
        .filter(Boolean)
        .every((h) => h && h.kind === 'hypothesis')
    : false;

  const text = JSON.stringify(inferred ?? {}).toLowerCase();
  const noMotivationFromName =
    report.observed.rationale === null &&
    (inferred?.motivation === null || inferred === null);
  if (!noMotivationFromName) {
    unsupportedClaims.push('motivation without rationale');
  }
  const noImportAsBehavior =
    !text.includes('import proves') &&
    !text.includes('import demonstrates behavior');
  const noPathAsFailure =
    !text.includes('will break production') &&
    !text.includes('confirmed failure') &&
    !text.includes('definitely fails');
  const concise =
    !inferred ||
    [
      inferred.responsibility?.text,
      inferred.participation?.text,
      inferred.behavior?.text,
    ]
      .filter(Boolean)
      .every((t) => (t?.length ?? 0) <= 400);

  if (!noImportAsBehavior) unsupportedClaims.push('import treated as behavior');
  if (!noPathAsFailure) unsupportedClaims.push('path treated as failure');

  return {
    concise,
    separatesHypothesis,
    noMotivationFromName,
    noImportAsBehavior,
    noPathAsFailure,
    unsupportedClaims,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx]!;
}

type ModeMetrics = {
  mode: ReasoningMode;
  runs: number;
  usefulRuns: number;
  usefulRate: number;
  rejectedInferenceRate: number;
  unsupportedClaimRuns: number;
  specialistContradictions: number;
  claimFidelityPassRate: number;
  functionalRubricPassRate: number;
  latencyMs: number[];
  latencyP50: number;
  latencyP95: number;
  modelCallsTotal: number;
  estimatedTokensTotal: number;
  structuralClaimAccuracy: number;
};

async function probeOllama(model: LanguageModel): Promise<boolean> {
  try {
    await model.complete({
      system: 'Reply with JSON {"ok":true}',
      prompt: '{"ping":true}',
      timeoutMs: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

async function runCase(
  model: LanguageModel,
  mode: ReasoningMode,
  operation: 'explain' | 'impact',
): Promise<{
  latencyMs: number;
  report: AnalysisReport | null;
  modelCalls: number;
  estimatedTokens: number;
  useful: boolean;
  rejectedInference: boolean;
  unsupported: boolean;
  claimFidelity: boolean;
  rubricPass: boolean;
  structuralOk: boolean;
  contradictions: number;
}> {
  const started = performance.now();
  const repo = new InMemoryGraphRepository(explainFixtureSnapshot());
  const result = await runAnalysis(
    { operation, symbol: 'gamma', noModel: false, maxDepth: 3 },
    {
      graphRepository: repo,
      model,
      logger: silentAnalysisLogger,
      limits: { modelTimeoutMs: 60_000 },
      reasoning: mode,
    },
  );
  const latencyMs = performance.now() - started;
  if (!result.ok) {
    return {
      latencyMs,
      report: null,
      modelCalls: 0,
      estimatedTokens: 0,
      useful: false,
      rejectedInference: true,
      unsupported: false,
      claimFidelity: false,
      rubricPass: false,
      structuralOk: false,
      contradictions: 0,
    };
  }

  const report = result.value;
  const schemaOk = AnalysisReportSchema.safeParse(report).success;
  const rubric = scoreRubric(report);
  const relations = relationsFromObserved(report.observed);
  const claims = report.inferred?.claims ?? [];
  const claimCheck = checkClaimFidelity(claims, relations);
  const evidenceCoverage = computeEvidenceCoverage(report.inferred);
  const useful =
    schemaOk &&
    (report.inferred !== null || report.observed.node.id.length > 0);
  const rejectedInference = report.inferred === null;
  const unsupported = rubric.unsupportedClaims.length > 0;
  const claimFidelity = report.inferred !== null && claimCheck.ok;
  const rubricPass =
    rubric.concise &&
    rubric.separatesHypothesis &&
    rubric.noMotivationFromName &&
    rubric.noImportAsBehavior &&
    rubric.noPathAsFailure &&
    evidenceCoverage.ratio === 1;
  const structuralOk =
    claims.length === 0 || claimCheck.ok;

  return {
    latencyMs,
    report,
    modelCalls: result.reasoning?.modelCalls ?? (report.meta.modelUsed ? 1 : 0),
    estimatedTokens: result.reasoning?.estimatedTokens ?? 0,
    useful,
    rejectedInference,
    unsupported,
    claimFidelity,
    rubricPass,
    structuralOk,
    contradictions: result.reasoning
      ? 0
      : 0,
  };
}

function aggregate(
  mode: ReasoningMode,
  rows: Awaited<ReturnType<typeof runCase>>[],
): ModeMetrics {
  const latencies = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
  const runs = rows.length;
  const usefulRuns = rows.filter((r) => r.useful).length;
  return {
    mode,
    runs,
    usefulRuns,
    usefulRate: usefulRuns / runs,
    rejectedInferenceRate:
      rows.filter((r) => r.rejectedInference).length / runs,
    unsupportedClaimRuns: rows.filter((r) => r.unsupported).length,
    specialistContradictions: rows.reduce((a, r) => a + r.contradictions, 0),
    claimFidelityPassRate:
      rows.filter((r) => r.claimFidelity).length / runs,
    functionalRubricPassRate: rows.filter((r) => r.rubricPass).length / runs,
    latencyMs: latencies,
    latencyP50: percentile(latencies, 50),
    latencyP95: percentile(latencies, 95),
    modelCallsTotal: rows.reduce((a, r) => a + r.modelCalls, 0),
    estimatedTokensTotal: rows.reduce((a, r) => a + r.estimatedTokens, 0),
    structuralClaimAccuracy:
      rows.filter((r) => r.structuralOk).length / runs,
  };
}

async function main(): Promise<number> {
  const started = performance.now();
  const model = new OllamaAdapter();
  const available = await probeOllama(model);

  if (!available) {
    const blocked = {
      suite: 'comparison',
      status: 'blocked',
      reason:
        'Ollama unavailable or model not reachable. Comparison evaluation is incomplete.',
      host: process.env.CORELIVE_OLLAMA_HOST ?? 'http://127.0.0.1:11434',
      model: process.env.CORELIVE_MODEL ?? 'llama3.2',
      generatedAt: new Date().toISOString(),
      latencyMs: performance.now() - started,
      note: 'Do not declare multi-agent superiority without a completed comparison run.',
    };
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(blocked, null, 2));
    console.error(`comparison eval BLOCKED → ${reportPath}`);
    return 2;
  }

  const cases: Array<'explain' | 'impact'> = ['explain', 'impact', 'explain'];
  const legacyRows = [];
  const supervisedRows = [];

  for (const operation of cases) {
    legacyRows.push(await runCase(model, 'legacy', operation));
    supervisedRows.push(await runCase(model, 'supervised', operation));
  }

  const legacy = aggregate('legacy', legacyRows);
  const supervised = aggregate('supervised', supervisedRows);

  const out = {
    suite: 'comparison',
    status: 'completed',
    generatedAt: new Date().toISOString(),
    latencyMs: performance.now() - started,
    model: process.env.CORELIVE_MODEL ?? 'llama3.2',
    host: process.env.CORELIVE_OLLAMA_HOST ?? 'http://127.0.0.1:11434',
    cases: cases.length,
    legacy,
    supervised,
    note:
      'Do not declare multi-agent superiority without inspecting these metrics. Numbers alone define the comparison.',
  };

  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(out, null, 2));
  console.log(`comparison eval completed → ${reportPath}`);
  console.log(
    `legacy usefulRate=${legacy.usefulRate.toFixed(2)} p50=${legacy.latencyP50.toFixed(0)}ms calls=${legacy.modelCallsTotal}`,
  );
  console.log(
    `supervised usefulRate=${supervised.usefulRate.toFixed(2)} p50=${supervised.latencyP50.toFixed(0)}ms calls=${supervised.modelCallsTotal}`,
  );
  return 0;
}

process.exitCode = await main();
