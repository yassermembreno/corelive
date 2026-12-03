import {
  runAnalysis,
  OllamaAdapter,
  consoleAnalysisLogger,
  limitsFromEnv,
  presentReport,
  type AnalysisReport,
  type SourceEvidencePresentation,
  type SourceEvidenceResult,
} from '@corelive/analysis';
import { EdgeType } from '@corelive/domain';
import { SqliteGraphRepository } from '@corelive/storage-sqlite';

import { resolveUserPath } from './resolve-user-path.js';

export function parseEdgeTypes(raw: string | undefined): EdgeType[] | undefined {
  if (!raw) {
    return undefined;
  }
  const values = raw.split(',').map((v) => v.trim()).filter(Boolean);
  const valid = new Set(Object.values(EdgeType));
  for (const value of values) {
    if (!valid.has(value as EdgeType)) {
      throw new Error(
        `INVALID_EDGE_TYPE: ${value} (expected one of ${[...valid].join(', ')})`,
      );
    }
  }
  return values as EdgeType[];
}

export function toPresentationEvidence(
  sourceEvidence: SourceEvidenceResult | null | undefined,
  requested: boolean,
): SourceEvidencePresentation {
  if (!requested) {
    return { status: 'not_requested' };
  }
  if (!sourceEvidence) {
    return { status: 'unavailable', reason: 'No source evidence returned.' };
  }
  return {
    status: sourceEvidence.status,
    filePath: sourceEvidence.filePath,
    startLine: sourceEvidence.startLine,
    endLine: sourceEvidence.endLine,
    snapshotId: sourceEvidence.snapshotId,
    reason: sourceEvidence.reason,
    truncated: sourceEvidence.truncated,
  };
}

export type AnalysisCliOpts = {
  snapshot?: string;
  depth?: string;
  type?: string;
  json?: boolean;
  debug?: boolean;
  repo?: string;
  /**
   * Commander maps `--no-model` onto `model` (default true).
   * When false, skip the language model.
   */
  model?: boolean;
};

export async function runAnalysisCli(
  operation: 'explain' | 'impact',
  symbol: string,
  opts: AnalysisCliOpts,
  dbPath: string,
): Promise<number> {
  let edgeTypes: EdgeType[] | undefined;
  try {
    edgeTypes = parseEdgeTypes(opts.type);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const maxDepth = opts.depth !== undefined ? Number(opts.depth) : undefined;
  if (maxDepth !== undefined && (!Number.isInteger(maxDepth) || maxDepth < 0)) {
    console.error(`INVALID_DEPTH: ${opts.depth}`);
    return 1;
  }

  const noModel = opts.model === false;
  const repositoryRoot = opts.repo ? resolveUserPath(opts.repo) : undefined;
  const repo = new SqliteGraphRepository(dbPath);
  try {
    const model = noModel ? null : new OllamaAdapter();
    const result = await runAnalysis(
      {
        operation,
        symbol,
        snapshotId: opts.snapshot,
        maxDepth,
        edgeTypes,
        noModel,
      },
      {
        graphRepository: repo,
        model,
        logger: consoleAnalysisLogger,
        repositoryRoot,
        limits: limitsFromEnv(),
      },
    );

    if (!result.ok) {
      const error = result.error;
      if (error.code === 'SNAPSHOT_NOT_FOUND') {
        console.error(
          error.snapshotId
            ? `SNAPSHOT_NOT_FOUND: ${error.snapshotId}`
            : 'SNAPSHOT_NOT_FOUND: no snapshots in database',
        );
      } else if (error.code === 'SYMBOL_NOT_FOUND') {
        console.error(`SYMBOL_NOT_FOUND: ${error.symbol}`);
      } else if (error.code === 'SYMBOL_AMBIGUOUS') {
        console.error(`SYMBOL_AMBIGUOUS: ${error.symbol}`);
        for (const c of error.candidates) {
          const loc = c.location.filePath;
          const line =
            c.location.startLine != null ? `:${c.location.startLine}` : '';
          if (opts.debug) {
            console.error(`  - ${c.name} (${c.id}) ${loc}${line}`);
          } else {
            console.error(`  - ${c.name} ${loc}${line}`);
          }
        }
      } else if (error.code === 'INVALID_REQUEST') {
        console.error(`INVALID_REQUEST: ${error.message}`);
      } else {
        console.error(JSON.stringify(error));
      }
      return 1;
    }

    if (opts.json) {
      console.log(JSON.stringify(result.value, null, 2));
    } else {
      const text = presentReport(result.value as AnalysisReport, {
        debug: opts.debug === true,
        sourceEvidence: toPresentationEvidence(
          result.sourceEvidence,
          Boolean(repositoryRoot),
        ),
      });
      console.log(text);
    }
    return 0;
  } finally {
    repo.close();
  }
}
