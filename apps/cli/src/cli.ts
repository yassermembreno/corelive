import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

import { Command } from 'commander';
import {
  IndexRepository,
} from '@corelive/core-engine';
import {
  GRAPHIFYY_PACKAGE,
  GRAPHIFYY_PIN,
  GraphifySourceIndexer,
  assertCompatibleGraphifyVersion,
} from '@corelive/source-graphify';
import { SqliteGraphRepository } from '@corelive/storage-sqlite';

import { argvForCommander } from './argv-for-commander.js';
import { resolveUserPath } from './resolve-user-path.js';
import { runAnalysisCli, type AnalysisCliOpts } from './run-analysis-cli.js';
import {
  runDependencies,
  runDependents,
  runEvidence,
  runPath,
  runWhoCalls,
  type QueryCliOpts,
} from './query-cli.js';

export function resolveDataDir(): string {
  return (
    process.env.CORELIVE_DATA_DIR?.trim() ||
    join(homedir(), '.corelive')
  );
}

export function resolveDbPath(): string {
  return join(resolveDataDir(), 'corelive.sqlite');
}

export async function runCommand(
  command: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => {
      stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function which(bin: string): Promise<string | null> {
  const result = await runCommand(process.platform === 'win32' ? 'where' : 'which', [
    bin,
  ]).catch(() => null);
  if (!result || result.code !== 0) {
    return null;
  }
  return result.stdout.trim().split('\n')[0] ?? null;
}

export async function doctor(): Promise<number> {
  const uvPath = await which('uv');
  const graphifyPath = await which(process.env.GRAPHIFY_BIN?.trim() || 'graphify');

  console.log('CoreLive doctor');
  console.log(`  uv: ${uvPath ?? 'NOT FOUND'}`);
  console.log(`  graphify: ${graphifyPath ?? 'NOT FOUND'}`);
  console.log(`  required pin: ${GRAPHIFYY_PACKAGE}==${GRAPHIFYY_PIN}`);

  if (!uvPath) {
    console.error('  FAIL: install uv (https://docs.astral.sh/uv/) then run `corelive setup`');
    return 1;
  }

  if (!graphifyPath) {
    console.error('  FAIL: graphify not on PATH — run `corelive setup`');
    return 1;
  }

  const version = await runCommand(graphifyPath, ['--version']);
  const versionText = (version.stdout || version.stderr).trim();
  console.log(`  graphify --version: ${versionText || '(empty)'}`);

  if (!assertCompatibleGraphifyVersion(versionText)) {
    console.error(
      `  FAIL: incompatible version (want ${GRAPHIFYY_PIN}). Run \`corelive setup\`.`,
    );
    return 1;
  }

  console.log('  Status: compatible');
  return 0;
}

export async function setup(): Promise<number> {
  const uvPath = await which('uv');
  if (!uvPath) {
    console.error('uv not found. Install uv first: https://docs.astral.sh/uv/');
    return 1;
  }

  console.log(`Installing ${GRAPHIFYY_PACKAGE}==${GRAPHIFYY_PIN} via uv tool...`);
  const result = await runCommand(uvPath, [
    'tool',
    'install',
    `${GRAPHIFYY_PACKAGE}==${GRAPHIFYY_PIN}`,
    '--force',
  ]);

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.code !== 0) {
    console.error('setup failed');
    return result.code;
  }

  console.log('Done. Run `corelive doctor` to verify.');
  return 0;
}

export async function indexRepository(
  sourcePath: string,
  options: { keepExtractOnFailure?: string } = {},
): Promise<number> {
  const abs = resolveUserPath(sourcePath);
  const dataDir = resolveDataDir();
  mkdirSync(dataDir, { recursive: true });

  const dbPath = resolveDbPath();
  const repo = new SqliteGraphRepository(dbPath);
  const indexer = new GraphifySourceIndexer();
  const indexRepository = new IndexRepository(indexer, repo);

  const keepExtractOnFailureDir = options.keepExtractOnFailure
    ? resolveUserPath(options.keepExtractOnFailure)
    : undefined;

  try {
    console.log(`Indexing ${abs}`);
    console.log(`Database: ${dbPath}`);
    if (keepExtractOnFailureDir) {
      console.log(
        `On failure, Graphify graph.json will be copied to: ${keepExtractOnFailureDir}`,
      );
    }

    const outcome = await indexRepository.index({
      sourcePath: abs,
      keepExtractOnFailureDir,
    });

    if (outcome.status === 'INDEXED') {
      console.log(`Status: INDEXED`);
      console.log(`Snapshot: ${outcome.snapshotId}`);
      if (outcome.warnings.length > 0) {
        console.log(`Warnings: ${outcome.warnings.length}`);
        for (const warning of outcome.warnings) {
          console.log(`  - [${warning.code}] ${warning.message}`);
          if (
            warning.details &&
            warning.message.startsWith('Dropped') &&
            typeof warning.details.droppedCount === 'number'
          ) {
            const byRel = warning.details.bySourceRelation;
            if (byRel && typeof byRel === 'object') {
              console.log(
                `    by relation: ${JSON.stringify(byRel)}`,
              );
            }
          }
        }
      }
      return 0;
    }

    if (outcome.status === 'UNCHANGED') {
      console.log(`Status: UNCHANGED`);
      console.log(`Snapshot: ${outcome.snapshotId}`);
      return 0;
    }

    console.error(`Status: FAILED`);
    console.error(`Stage: ${outcome.stage}`);
    console.error(`Failure: ${outcome.failure}`);
    if (outcome.message) {
      console.error(`Message: ${outcome.message}`);
    }
    return 1;
  } finally {
    repo.close();
  }
}

const program = new Command();

program
  .name('corelive')
  .description('CoreLive — Graphify-native software knowledge model')
  .version('0.0.1');

program
  .command('doctor')
  .description('Verify uv and pinned graphifyy are available')
  .action(async () => {
    process.exitCode = await doctor();
  });

program
  .command('setup')
  .description(`Install pinned ${GRAPHIFYY_PACKAGE}==${GRAPHIFYY_PIN}`)
  .action(async () => {
    process.exitCode = await setup();
  });

program
  .command('index')
  .description('Index a repository with Graphify and persist a KnowledgeSnapshot')
  .argument('<repository>', 'Path to the repository')
  .option(
    '--keep-extract-on-failure <dir>',
    'On index failure, copy Graphify graph.json into <dir> before temp cleanup',
  )
  .action(
    async (
      repository: string,
      opts: { keepExtractOnFailure?: string },
    ) => {
      process.exitCode = await indexRepository(repository, opts);
    },
  );

const query = program
  .command('query')
  .description(
    'Query a persisted KnowledgeSnapshot (Graphify names: PublicController, .reserve())',
  );

query
  .command('who-calls')
  .description('Incoming CALLS edges (who calls the symbol)')
  .argument('<symbol>', 'Node id or exact Graphify name')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--json', 'Emit structured query JSON')
  .option('--debug', 'Include Graphify ids')
  .action(async (symbol: string, opts: QueryCliOpts) => {
    process.exitCode = await runWhoCalls(symbol, opts, resolveDbPath());
  });

query
  .command('dependents')
  .description('Incoming edges (optionally filtered by --type)')
  .argument('<symbol>', 'Node id or exact Graphify name')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--type <EdgeType>', 'Comma-separated EdgeType filter')
  .option('--json', 'Emit structured query JSON')
  .option('--debug', 'Include Graphify ids')
  .action(async (symbol: string, opts: QueryCliOpts) => {
    process.exitCode = await runDependents(symbol, opts, resolveDbPath());
  });

query
  .command('dependencies')
  .description('Outgoing edges (optionally filtered by --type)')
  .argument('<symbol>', 'Node id or exact Graphify name')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--type <EdgeType>', 'Comma-separated EdgeType filter')
  .option('--json', 'Emit structured query JSON')
  .option('--debug', 'Include Graphify ids')
  .action(async (symbol: string, opts: QueryCliOpts) => {
    process.exitCode = await runDependencies(symbol, opts, resolveDbPath());
  });

query
  .command('path')
  .description('Shortest directed path (BFS); exit 2 if NO_PATH')
  .argument('<from>', 'Source symbol')
  .argument('<to>', 'Target symbol')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--json', 'Emit structured query JSON')
  .option('--debug', 'Include Graphify ids')
  .action(async (from: string, to: string, opts: QueryCliOpts) => {
    process.exitCode = await runPath(from, to, opts, resolveDbPath());
  });

query
  .command('evidence')
  .description('Original node location and incident edge evidence')
  .argument('<symbol>', 'Node id or exact Graphify name')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--json', 'Emit structured query JSON')
  .option('--debug', 'Include Graphify ids')
  .option(
    '--repo <path>',
    'Explicit repository root for verified source excerpts',
  )
  .action(async (symbol: string, opts: QueryCliOpts) => {
    process.exitCode = await runEvidence(symbol, opts, resolveDbPath());
  });

program
  .command('explain')
  .description(
    'Explain a component from a KnowledgeSnapshot (human-readable by default; optional local model)',
  )
  .argument('<symbol>', 'Node id or exact Graphify name')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--json', 'Emit the structured AnalysisReport JSON')
  .option('--no-model', 'Skip the language model (deterministic report only)')
  .option(
    '--repo <path>',
    'Explicit repository root for verified source excerpts (must match snapshot fingerprint)',
  )
  .option('--debug', 'Include Graphify ids and technical limitation details')
  .action(async (symbol: string, opts: AnalysisCliOpts) => {
    process.exitCode = await runAnalysisCli(
      'explain',
      symbol,
      opts,
      resolveDbPath(),
    );
  });

const analyze = program
  .command('analyze')
  .description('Structural analysis over a KnowledgeSnapshot');

analyze
  .command('impact')
  .description(
    'Impact analysis: CALLS / IMPORTS / REFERENCES consumers (CONTAINS excluded by default)',
  )
  .argument('<symbol>', 'Node id or exact Graphify name')
  .option('--snapshot <id>', 'Snapshot id (default: latest)')
  .option('--depth <n>', 'Max neighborhood depth (0-5)')
  .option('--type <EdgeType>', 'Comma-separated EdgeType filter')
  .option('--json', 'Emit the structured AnalysisReport JSON')
  .option('--no-model', 'Skip the language model (deterministic report only)')
  .option(
    '--repo <path>',
    'Explicit repository root for verified source excerpts (must match snapshot fingerprint)',
  )
  .option('--debug', 'Include Graphify ids and technical limitation details')
  .action(async (symbol: string, opts: AnalysisCliOpts) => {
    process.exitCode = await runAnalysisCli(
      'impact',
      symbol,
      opts,
      resolveDbPath(),
    );
  });

export async function runCli(argv: string[] = process.argv): Promise<void> {
  await program.parseAsync(argvForCommander(argv));
}

const cliEntryArg = process.argv[1] ?? '';
const isCliEntrypoint =
  cliEntryArg.endsWith('cli.ts') || cliEntryArg.endsWith('cli.js');

if (isCliEntrypoint) {
  await runCli();
}
