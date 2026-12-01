import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import {
  IndexRepository,
  SnapshotQueryService,
  ok,
  type Result,
} from '@corelive/core-engine';
import {
  GraphifySourceIndexer,
  resolveGraphifyGraphJsonPath,
} from '@corelive/source-graphify';
import { SqliteGraphRepository } from '@corelive/storage-sqlite';
import { describe, expect, it } from 'vitest';

const unresolvedFixture = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../packages/source-graphify/test/fixtures/unresolved-refs/graph.json',
);

type RunnerResult = Result<
  {
    toolVersion: string;
    outputDirectory: string;
    durationMs: number;
    exitCode: number;
    graphJsonPath: string;
  },
  'EXTRACTION_FAILED'
>;

async function git(cwd: string, args: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn('git', args, {
      cwd,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'CoreLive',
        GIT_AUTHOR_EMAIL: 'test@corelive.local',
        GIT_COMMITTER_NAME: 'CoreLive',
        GIT_COMMITTER_EMAIL: 'test@corelive.local',
      },
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`git failed: ${args.join(' ')}`));
    });
  });
}

describe('external index e2e (unresolved Graphify refs)', () => {
  it(
    'indexes fixture with dangling ref_node_path, persists closed graph, exposes warnings',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'corelive-ext-idx-'));
      const dataDir = join(root, 'data');
      const repoDir = join(root, 'repo');
      await mkdir(join(repoDir, 'src'), { recursive: true });
      await mkdir(dataDir, { recursive: true });
      await writeFile(join(repoDir, 'src/a.js'), 'export const a = 1;\n');
      await writeFile(
        join(repoDir, 'package.json'),
        JSON.stringify({ name: 'ext-unresolved', type: 'module' }),
      );
      await git(repoDir, ['init']);
      await git(repoDir, ['add', '.']);
      await git(repoDir, ['commit', '-m', 'init']);

      const runner = {
        execute: (request: {
          repositoryPath: string;
          outputDirectory: string;
        }): Promise<RunnerResult> =>
          Promise.resolve(
            ok({
              toolVersion: '0.9.16',
              outputDirectory: request.outputDirectory,
              durationMs: 1,
              exitCode: 0,
              graphJsonPath: unresolvedFixture,
            }),
          ),
      };

      const dbPath = join(dataDir, 'corelive.sqlite');
      const storage = new SqliteGraphRepository(dbPath);
      const indexer = new GraphifySourceIndexer(runner);
      const indexRepository = new IndexRepository(indexer, storage);

      try {
        const outcome = await indexRepository.index({ sourcePath: repoDir });
        expect(outcome.status).toBe('INDEXED');
        if (outcome.status !== 'INDEXED') {
          return;
        }

        expect(outcome.warnings.length).toBeGreaterThan(0);
        expect(
          outcome.warnings.some(
            (w) =>
              w.code === 'UNRESOLVED_EDGE_ENDPOINT' &&
              typeof w.details?.droppedCount === 'number' &&
              (w.details.droppedCount as number) >= 2,
          ),
        ).toBe(true);

        const snapshot = await storage.getById(outcome.snapshotId);
        expect(snapshot).not.toBeNull();
        if (!snapshot) {
          return;
        }

        const nodeIds = new Set(snapshot.nodes.map((n) => n.id));
        for (const edge of snapshot.edges) {
          expect(nodeIds.has(edge.source)).toBe(true);
          expect(nodeIds.has(edge.target)).toBe(true);
        }
        expect(
          snapshot.edges.some(
            (e) =>
              e.target.includes('ref_node_path') ||
              e.target.includes('ref_vitest'),
          ),
        ).toBe(false);

        const queries = new SnapshotQueryService(storage);
        const deps = await queries.dependencies('examples/auth/index.js', {
          snapshotId: outcome.snapshotId,
        });
        expect(deps.ok).toBe(true);
        if (deps.ok) {
          // Closed IMPORTS edge to index.js remains; ref_* were dropped.
          expect(
            deps.value.hits.some((h) => h.node.name === 'index.js'),
          ).toBe(true);
          expect(
            deps.value.hits.some((h) => h.node.id.includes('ref_')),
          ).toBe(false);
        }
      } finally {
        storage.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it('keeps graph.json on failure when keepExtractOnFailureDir is set', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-ext-keep-'));
    const repoDir = join(root, 'repo');
    const keepDir = join(root, 'keep');
    await mkdir(join(repoDir, 'src'), { recursive: true });
    await writeFile(join(repoDir, 'src/a.js'), 'export const a = 1;\n');
    await writeFile(
      join(repoDir, 'package.json'),
      JSON.stringify({ name: 'ext-keep', type: 'module' }),
    );
    await git(repoDir, ['init']);
    await git(repoDir, ['add', '.']);
    await git(repoDir, ['commit', '-m', 'init']);

    let outputDirectory = '';
    const runner = {
      execute: async (request: {
        repositoryPath: string;
        outputDirectory: string;
      }): Promise<RunnerResult> => {
        outputDirectory = request.outputDirectory;
        const graphPath = resolveGraphifyGraphJsonPath(request.outputDirectory);
        await mkdir(dirname(graphPath), { recursive: true });
        await writeFile(
          graphPath,
          JSON.stringify({ nodes: [{ id: 'only' }], edges: [] }),
        );
        return ok({
          toolVersion: '0.9.16',
          outputDirectory: request.outputDirectory,
          durationMs: 1,
          exitCode: 0,
          graphJsonPath: graphPath,
        });
      },
    };

    const indexer = new GraphifySourceIndexer(runner);
    await expect(
      indexer.index({
        sourcePath: repoDir,
        keepExtractOnFailureDir: keepDir,
      }),
    ).rejects.toThrow(/extract kept at/);

    await access(join(keepDir, 'graph.json'));
    await expect(access(outputDirectory)).rejects.toThrow();
    await rm(root, { recursive: true, force: true });
  });
});
