import { realpathSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import {
  CANONICAL_SCHEMA_VERSION,
  GRAPHIFYY_PIN,
} from './boundary/pin.js';
import { resolveGraphifyGraphJsonPath } from './boundary/output-path.js';
import { GraphifyReader } from './graphify-reader.js';
import { mapGraphifyGraphToSnapshot } from './mapping/graph-mapper.js';
import { partitionResolvedEdges } from './mapping/unresolved-edges.js';
import {
  DefaultGraphifyRunner,
  type GraphifyRunner,
} from './runner/graphify-runner.js';
import { validateGraphifySchema } from './validation/graphify-schema-validator.js';
import { KnowledgeSnapshotValidator } from './validation/knowledge-snapshot-validator.js';
import {
  computeSourceIdentity,
  IndexError,
  type SourceIndexResult,
  type SourceIndexer,
  type IndexSourceRequest,
} from '@corelive/core-engine';
import type { SourceIdentity } from '@corelive/domain';

function identityChanged(
  before: SourceIdentity,
  after: SourceIdentity,
): boolean {
  return (
    before.contentFingerprint !== after.contentFingerprint ||
    before.commitSha !== after.commitSha ||
    before.dirty !== after.dirty
  );
}

/**
 * Graphify emits usable `source_file` relatives when `--out` shares a path
 * prefix with the repository. Placing `--out` under `os.tmpdir()` while the
 * repo lives under `/tmp` (macOS: `/private/tmp`) yields bare basenames and
 * empty CoreLive evidence paths.
 */
export function resolveGraphifyOutputBase(repositoryRoot: string): string {
  try {
    return dirname(realpathSync(repositoryRoot));
  } catch {
    return dirname(repositoryRoot);
  }
}

async function createGraphifyOutputDirectory(
  repositoryRoot: string,
): Promise<string> {
  const preferredBase = resolveGraphifyOutputBase(repositoryRoot);
  try {
    return await mkdtemp(join(preferredBase, '.corelive-graphify-'));
  } catch {
    return mkdtemp(join(tmpdir(), 'corelive-graphify-'));
  }
}

async function preserveGraphJsonOnFailure(
  graphJsonPath: string | undefined,
  keepDir: string | undefined,
): Promise<string | undefined> {
  if (!keepDir || !graphJsonPath) {
    return undefined;
  }
  try {
    await mkdir(keepDir, { recursive: true });
    const dest = join(keepDir, 'graph.json');
    await copyFile(graphJsonPath, dest);
    return dest;
  } catch {
    return undefined;
  }
}

export class GraphifySourceIndexer implements SourceIndexer {
  constructor(
    private readonly runner: GraphifyRunner = new DefaultGraphifyRunner(),
    private readonly reader: GraphifyReader = new GraphifyReader(),
    private readonly schemaValidator = validateGraphifySchema,
    private readonly snapshotValidator = new KnowledgeSnapshotValidator(),
  ) {}

  async index(request: IndexSourceRequest): Promise<SourceIndexResult> {
    const repositoryRoot = resolve(request.sourcePath);
    const identityBefore = await computeSourceIdentity(repositoryRoot);

    const outputDirectory =
      await createGraphifyOutputDirectory(repositoryRoot);

    let extractionDurationMs = 0;
    let graphJsonPath: string | undefined = resolveGraphifyGraphJsonPath(
      outputDirectory,
    );

    try {
      const execution = await this.runner.execute({
        repositoryPath: repositoryRoot,
        outputDirectory,
        timeoutMs: 10 * 60 * 1000,
      });

      if (!execution.ok) {
        throw new IndexError(
          execution.error,
          'extract',
          `Graphify extraction failed: ${execution.error}`,
        );
      }

      extractionDurationMs = execution.value.durationMs;
      graphJsonPath = execution.value.graphJsonPath;

      const identityAfter = await computeSourceIdentity(repositoryRoot);
      if (identityChanged(identityBefore, identityAfter)) {
        throw new IndexError(
          'SOURCE_CHANGED_DURING_EXTRACTION',
          'extract',
          'Repository content changed during Graphify extraction',
        );
      }

      return await this.buildResult({
        graphJsonPath: execution.value.graphJsonPath,
        identity: identityAfter,
        repositoryRoot,
        durationMs: extractionDurationMs,
        // Graphify `source_file` relatives are vs `--out`, not nested graphify-out/.
        graphifyOutputDir: outputDirectory,
      });
    } catch (error) {
      const kept = await preserveGraphJsonOnFailure(
        graphJsonPath,
        request.keepExtractOnFailureDir,
      );
      if (kept && error instanceof IndexError) {
        throw new IndexError(
          error.failure,
          error.stage,
          `${error.message} (extract kept at ${kept})`,
          { cause: error },
        );
      }
      if (kept && error instanceof Error) {
        throw new Error(`${error.message} (extract kept at ${kept})`, {
          cause: error,
        });
      }
      throw error;
    } finally {
      await rm(outputDirectory, { recursive: true, force: true }).catch(
        () => {},
      );
    }
  }

  async indexFromGraphJson(input: {
    graphJsonPath: string;
    identity: SourceIdentity;
    repositoryRoot?: string;
  }): Promise<SourceIndexResult> {
    return this.buildResult({
      graphJsonPath: input.graphJsonPath,
      identity: input.identity,
      repositoryRoot: input.repositoryRoot,
      durationMs: 0,
      graphifyOutputDir: dirname(resolve(input.graphJsonPath)),
    });
  }

  private async buildResult(input: {
    graphJsonPath: string;
    identity: SourceIdentity;
    repositoryRoot?: string;
    graphifyOutputDir?: string;
    durationMs: number;
  }): Promise<SourceIndexResult> {
    let rawGraph: unknown;

    try {
      rawGraph = await this.reader.read(input.graphJsonPath);
    } catch (error) {
      throw new IndexError(
        'OUTPUT_MISSING',
        'validate_external',
        `Failed to read graph.json: ${input.graphJsonPath}`,
        { cause: error },
      );
    }

    let graph;
    try {
      graph = this.schemaValidator(rawGraph);
    } catch (error) {
      if (error instanceof IndexError) {
        throw error;
      }
      throw new IndexError(
        'EXTERNAL_SCHEMA_INVALID',
        'validate_external',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }

    let snapshot;
    try {
      snapshot = mapGraphifyGraphToSnapshot(graph, input.identity, {
        repositoryRoot: input.repositoryRoot,
        graphifyOutputDir: input.graphifyOutputDir,
      });
    } catch (error) {
      throw new IndexError(
        'CANONICAL_MAPPING_FAILED',
        'map',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }

    const partitioned = partitionResolvedEdges(snapshot);
    snapshot = partitioned.snapshot;

    try {
      this.snapshotValidator.validate(snapshot);
    } catch (error) {
      if (error instanceof IndexError) {
        throw error;
      }
      throw new IndexError(
        'CANONICAL_VALIDATION_FAILED',
        'validate_canonical',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }

    return {
      snapshot,
      identity: input.identity,
      warnings: partitioned.warnings,
      extraction: {
        extractor: 'graphify',
        extractorVersion: GRAPHIFYY_PIN,
        canonicalSchemaVersion: CANONICAL_SCHEMA_VERSION,
        durationMs: input.durationMs,
      },
    };
  }
}
