import {
  presentDependencies,
  presentDependents,
  presentEvidence,
  presentPath,
  presentWhoCalls,
  resolveLimits,
  SourceEvidenceTool,
  type SourceEvidenceResult,
} from '@corelive/analysis';
import {
  SnapshotQueryService,
  type QueryError,
} from '@corelive/core-engine';
import { EdgeType } from '@corelive/domain';
import { SqliteGraphRepository } from '@corelive/storage-sqlite';

import { resolveUserPath } from './resolve-user-path.js';

export type QueryCliOpts = {
  snapshot?: string;
  type?: string;
  json?: boolean;
  debug?: boolean;
  repo?: string;
};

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

export function printQueryError(error: QueryError, debug = false): void {
  switch (error.code) {
    case 'SNAPSHOT_NOT_FOUND':
      console.error(
        error.snapshotId
          ? `SNAPSHOT_NOT_FOUND: ${error.snapshotId}`
          : 'SNAPSHOT_NOT_FOUND: no snapshots in database',
      );
      break;
    case 'SYMBOL_NOT_FOUND':
      console.error(`SYMBOL_NOT_FOUND: ${error.symbol}`);
      break;
    case 'SYMBOL_AMBIGUOUS':
      console.error(`SYMBOL_AMBIGUOUS: ${error.symbol}`);
      for (const c of error.candidates) {
        const loc = c.location.filePath;
        const line =
          c.location.startLine != null ? `:${c.location.startLine}` : '';
        if (debug) {
          console.error(`  - ${c.name} (${c.id}) ${loc}${line}`);
        } else {
          console.error(`  - ${c.name} ${loc}${line}`);
        }
      }
      break;
  }
}

async function withRepo<T>(
  dbPath: string,
  run: (
    service: SnapshotQueryService,
    repo: SqliteGraphRepository,
  ) => Promise<T>,
): Promise<T> {
  const repo = new SqliteGraphRepository(dbPath);
  try {
    return await run(new SnapshotQueryService(repo), repo);
  } finally {
    repo.close();
  }
}

async function optionalSourceEvidence(
  repo: SqliteGraphRepository,
  snapshotId: string,
  symbol: {
    name: string;
    type: string;
    location: { filePath: string; startLine?: number; endLine?: number };
  },
  repoPath: string | undefined,
): Promise<SourceEvidenceResult | null> {
  if (!repoPath) return null;
  const snapshot = await repo.getById(snapshotId);
  if (!snapshot) return null;
  const tool = new SourceEvidenceTool();
  return tool.retrieve({
    snapshot,
    filePath: symbol.location.filePath,
    startLine: symbol.location.startLine,
    endLine: symbol.location.endLine,
    symbolName: symbol.name,
    nodeType: symbol.type,
    repositoryRoot: resolveUserPath(repoPath),
    limits: resolveLimits(),
  });
}

export async function runWhoCalls(
  symbol: string,
  opts: QueryCliOpts,
  dbPath: string,
): Promise<number> {
  return withRepo(dbPath, async (service) => {
    const result = await service.whoCalls(symbol, {
      snapshotId: opts.snapshot,
    });
    if (!result.ok) {
      printQueryError(result.error, opts.debug === true);
      return 1;
    }
    if (opts.json) {
      console.log(JSON.stringify(result.value, null, 2));
      return 0;
    }
    process.stdout.write(
      presentWhoCalls(result.value.symbol, result.value.hits, {
        debug: opts.debug === true,
      }),
    );
    return 0;
  });
}

export async function runDependents(
  symbol: string,
  opts: QueryCliOpts,
  dbPath: string,
): Promise<number> {
  let edgeTypes: EdgeType[] | undefined;
  try {
    edgeTypes = parseEdgeTypes(opts.type);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  return withRepo(dbPath, async (service) => {
    const result = await service.dependents(symbol, {
      snapshotId: opts.snapshot,
      edgeTypes,
    });
    if (!result.ok) {
      printQueryError(result.error, opts.debug === true);
      return 1;
    }
    if (opts.json) {
      console.log(JSON.stringify(result.value, null, 2));
      return 0;
    }
    process.stdout.write(
      presentDependents(result.value.symbol, result.value.hits, {
        debug: opts.debug === true,
      }),
    );
    return 0;
  });
}

export async function runDependencies(
  symbol: string,
  opts: QueryCliOpts,
  dbPath: string,
): Promise<number> {
  let edgeTypes: EdgeType[] | undefined;
  try {
    edgeTypes = parseEdgeTypes(opts.type);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  return withRepo(dbPath, async (service) => {
    const result = await service.dependencies(symbol, {
      snapshotId: opts.snapshot,
      edgeTypes,
    });
    if (!result.ok) {
      printQueryError(result.error, opts.debug === true);
      return 1;
    }
    if (opts.json) {
      console.log(JSON.stringify(result.value, null, 2));
      return 0;
    }
    process.stdout.write(
      presentDependencies(result.value.symbol, result.value.hits, {
        debug: opts.debug === true,
      }),
    );
    return 0;
  });
}

export async function runPath(
  from: string,
  to: string,
  opts: QueryCliOpts,
  dbPath: string,
): Promise<number> {
  return withRepo(dbPath, async (service) => {
    const result = await service.path(from, to, {
      snapshotId: opts.snapshot,
    });
    if (!result.ok) {
      printQueryError(result.error, opts.debug === true);
      return 1;
    }

    if (opts.json) {
      console.log(JSON.stringify(result.value, null, 2));
      return result.value.path.status === 'no_path' ? 2 : 0;
    }

    process.stdout.write(
      presentPath(result.value.from, result.value.to, result.value.path, {
        debug: opts.debug === true,
      }),
    );
    return result.value.path.status === 'no_path' ? 2 : 0;
  });
}

export async function runEvidence(
  symbol: string,
  opts: QueryCliOpts,
  dbPath: string,
): Promise<number> {
  return withRepo(dbPath, async (service, repo) => {
    const result = await service.evidence(symbol, {
      snapshotId: opts.snapshot,
    });
    if (!result.ok) {
      printQueryError(result.error, opts.debug === true);
      return 1;
    }

    if (opts.json) {
      console.log(JSON.stringify(result.value, null, 2));
      return 0;
    }

    const sourceEvidence = await optionalSourceEvidence(
      repo,
      result.value.snapshotId,
      result.value.evidence.node,
      opts.repo,
    );

    const snapshot = await repo.getById(result.value.snapshotId);
    const nameById = new Map<string, string>();
    if (snapshot) {
      for (const n of snapshot.nodes) {
        nameById.set(n.id, n.name);
      }
    }

    process.stdout.write(
      presentEvidence(result.value.evidence, {
        debug: opts.debug === true,
        sourceEvidence,
      }, nameById),
    );
    return 0;
  });
}
