import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const indexMock = vi.hoisted(() => vi.fn());
const assertVersionMock = vi.hoisted(() => vi.fn(() => true));
const queryServiceMock = vi.hoisted(() => ({
  whoCalls: vi.fn(),
  dependents: vi.fn(),
  dependencies: vi.fn(),
  path: vi.fn(),
  evidence: vi.fn(),
}));
const runAnalysisMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

vi.mock('node:fs', () => ({
  mkdirSync: vi.fn(),
}));

vi.mock('@corelive/storage-sqlite', () => ({
  SqliteGraphRepository: vi.fn(function SqliteGraphRepository() {
    return {
      close: vi.fn(),
      getById: vi.fn().mockResolvedValue({
        id: 's',
        nodes: [{ id: 'n', name: 'sym' }],
      }),
    };
  }),
}));

vi.mock('@corelive/source-graphify', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@corelive/source-graphify')>();
  return {
    ...actual,
    GraphifySourceIndexer: vi.fn(function GraphifySourceIndexer() {
      return {};
    }),
    assertCompatibleGraphifyVersion: assertVersionMock,
  };
});

vi.mock('@corelive/core-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@corelive/core-engine')>();
  return {
    ...actual,
    IndexRepository: vi.fn(function IndexRepository() {
      return { index: indexMock };
    }),
    SnapshotQueryService: vi.fn(function SnapshotQueryService() {
      return queryServiceMock;
    }),
  };
});

vi.mock('@corelive/analysis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@corelive/analysis')>();
  return {
    ...actual,
    runAnalysis: runAnalysisMock,
    OllamaAdapter: vi.fn(function OllamaAdapter() {
      return {};
    }),
    presentReport: vi.fn(() => 'report'),
    presentWhoCalls: vi.fn(() => 'out'),
    presentDependents: vi.fn(() => 'out'),
    presentDependencies: vi.fn(() => 'out'),
    presentPath: vi.fn(() => 'out'),
    presentEvidence: vi.fn(() => 'out'),
    consoleAnalysisLogger: {},
  };
});

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

import {
  doctor,
  indexRepository,
  resolveDataDir,
  resolveDbPath,
  runCli,
  runCommand,
  setup,
  which,
} from '../src/cli.js';

function mockSpawnSequence(
  handlers: Array<{
    stdout?: string;
    stderr?: string;
    code?: number;
    error?: Error;
  }>,
): void {
  let call = 0;
  vi.mocked(spawn).mockImplementation(() => {
    const spec = handlers[call] ?? handlers[handlers.length - 1]!;
    call += 1;
    const child = new EventEmitter() as ReturnType<typeof spawn>;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdout, stderr });
    queueMicrotask(() => {
      if (spec.error) {
        child.emit('error', spec.error);
        return;
      }
      if (spec.stdout) stdout.write(spec.stdout);
      if (spec.stderr) stderr.write(spec.stderr);
      child.emit('close', spec.code ?? 0);
    });
    return child;
  });
}

describe('cli helpers', () => {
  const envBefore = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...envBefore };
    assertVersionMock.mockReturnValue(true);
  });

  afterEach(() => {
    process.env = envBefore;
    vi.restoreAllMocks();
  });

  it('resolveDataDir prefers CORELIVE_DATA_DIR', () => {
    process.env.CORELIVE_DATA_DIR = '  /data/corelive  ';
    expect(resolveDataDir()).toBe('/data/corelive');
  });

  it('resolveDbPath joins data dir and sqlite filename', () => {
    process.env.CORELIVE_DATA_DIR = '/tmp/cl';
    expect(resolveDbPath()).toBe('/tmp/cl/corelive.sqlite');
  });

  it('runCommand collects stdout, stderr, and exit code', async () => {
    mockSpawnSequence([{ stdout: 'hello\n', stderr: 'warn', code: 0 }]);
    const result = await runCommand('echo', ['hi']);
    expect(result).toEqual({ code: 0, stdout: 'hello\n', stderr: 'warn' });
  });

  it('runCommand treats null close code as failure', async () => {
    mockSpawnSequence([{ code: undefined as unknown as number }]);
    vi.mocked(spawn).mockImplementation(() => {
      const child = new EventEmitter() as ReturnType<typeof spawn>;
      Object.assign(child, {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      queueMicrotask(() => child.emit('close', null));
      return child;
    });
    const result = await runCommand('x', []);
    expect(result.code).toBe(1);
  });

  it('which returns null when locator fails', async () => {
    mockSpawnSequence([{ code: 1, stdout: '' }]);
    await expect(which('missing-bin')).resolves.toBeNull();
  });

  it('which returns first line of locator stdout', async () => {
    mockSpawnSequence([{ code: 0, stdout: '/usr/bin/uv\n/usr/bin/uv2\n' }]);
    await expect(which('uv')).resolves.toBe('/usr/bin/uv');
  });

  it('which uses where on win32', async () => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    mockSpawnSequence([{ code: 0, stdout: 'C:\\uv.exe\n' }]);
    await expect(which('uv')).resolves.toBe('C:\\uv.exe');
    Object.defineProperty(process, 'platform', { value: platform });
  });

  it('runCommand rejects when spawn errors', async () => {
    vi.mocked(spawn).mockImplementation(() => {
      const child = new EventEmitter() as ReturnType<typeof spawn>;
      Object.assign(child, {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      queueMicrotask(() => child.emit('error', new Error('spawn fail')));
      return child;
    });
    await expect(runCommand('bad', [])).rejects.toThrow('spawn fail');
  });

  it('doctor fails when uv is missing', async () => {
    mockSpawnSequence([{ code: 1 }]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(doctor()).resolves.toBe(1);
    expect(err).toHaveBeenCalled();
    log.mockRestore();
    err.mockRestore();
  });

  it('doctor fails when graphify is missing', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 1 },
    ]);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(doctor()).resolves.toBe(1);
    err.mockRestore();
  });

  it('doctor fails on incompatible graphify version', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: '/usr/bin/graphify\n' },
      { code: 0, stdout: 'graphifyy 0.0.1' },
    ]);
    assertVersionMock.mockReturnValue(false);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(doctor()).resolves.toBe(1);
    err.mockRestore();
  });

  it('doctor succeeds when toolchain is compatible', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: '/usr/bin/graphify\n' },
      { code: 0, stdout: '1.2.3' },
    ]);
    assertVersionMock.mockReturnValue(true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(doctor()).resolves.toBe(0);
  });

  it('setup fails without uv', async () => {
    mockSpawnSequence([{ code: 1 }]);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(setup()).resolves.toBe(1);
    err.mockRestore();
  });

  it('setup propagates install failure', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 3, stdout: 'out', stderr: 'err' },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(setup()).resolves.toBe(3);
    write.mockRestore();
    err.mockRestore();
  });

  it('setup succeeds after uv tool install', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: 'installed\n', stderr: 'log\n' },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(setup()).resolves.toBe(0);
  });

  it('doctor prints empty graphify version when output missing', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: '/usr/bin/graphify\n' },
      { code: 0, stdout: '', stderr: '' },
    ]);
    assertVersionMock.mockReturnValue(true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(doctor()).resolves.toBe(0);
  });

  it('doctor honors GRAPHIFY_BIN override', async () => {
    process.env.GRAPHIFY_BIN = ' /custom/graphify ';
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: '/custom/graphify\n' },
      { code: 0, stdout: '1.0' },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(doctor()).resolves.toBe(0);
  });

  it('indexRepository handles INDEXED with relation warnings', async () => {
    process.env.CORELIVE_DATA_DIR = '/tmp/index-data';
    indexMock.mockResolvedValue({
      status: 'INDEXED',
      snapshotId: 'snap-1',
      warnings: [
        {
          code: 'DROP',
          message: 'Dropped 3 edges',
          details: { droppedCount: 3, bySourceRelation: { CALLS: 2 } },
        },
        { code: 'OTHER', message: 'misc' },
      ],
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await indexRepository('./repo', {
      keepExtractOnFailure: './artifacts',
    });
    expect(code).toBe(0);
    expect(mkdirSync).toHaveBeenCalled();
  });

  it('indexRepository handles UNCHANGED', async () => {
    indexMock.mockResolvedValue({
      status: 'UNCHANGED',
      snapshotId: 'snap-same',
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(indexRepository('/abs/repo')).resolves.toBe(0);
  });

  it('indexRepository handles FAILED with message', async () => {
    indexMock.mockResolvedValue({
      status: 'FAILED',
      stage: 'extract',
      failure: 'GRAPHIFY_EXIT',
      message: 'boom',
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(indexRepository('/abs/repo')).resolves.toBe(1);
    err.mockRestore();
  });
});

describe('runCli wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertVersionMock.mockReturnValue(true);
    process.env.CORELIVE_DATA_DIR = '/tmp/corelive-cli-test';
    const neighborOk = {
      ok: true,
      value: {
        snapshotId: 's',
        symbol: { id: 'n', name: 'sym', location: { filePath: 'f.ts' } },
        hits: [],
      },
    };
    queryServiceMock.whoCalls.mockResolvedValue(neighborOk);
    queryServiceMock.dependents.mockResolvedValue(neighborOk);
    queryServiceMock.dependencies.mockResolvedValue(neighborOk);
    runAnalysisMock.mockResolvedValue({
      ok: true,
      value: { operation: 'explain' },
      sourceEvidence: null,
    });
    indexMock.mockResolvedValue({
      status: 'UNCHANGED',
      snapshotId: 'snap',
    });
  });

  it('parseAsync doctor sets exitCode via action', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: '/usr/bin/graphify\n' },
      { code: 0, stdout: '1.0' },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const prev = process.exitCode;
    await runCli(['node', 'cli.ts', 'doctor']);
    expect(process.exitCode).toBe(0);
    process.exitCode = prev;
  });

  it('wires setup, index, query, explain, and impact', async () => {
    mockSpawnSequence([
      { code: 0, stdout: '/usr/bin/uv\n' },
      { code: 0, stdout: 'installed' },
    ]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await runCli(['node', 'cli.ts', 'setup']);
    expect(process.exitCode).toBe(0);

    await runCli(['node', 'cli.ts', 'index', '/repo']);
    expect(process.exitCode).toBe(0);

    await runCli(['node', 'cli.ts', 'query', 'who-calls', 'sym']);
    expect(process.exitCode).toBe(0);

    await runCli(['node', 'cli.ts', 'query', 'dependents', 'sym']);
    expect(process.exitCode).toBe(0);

    await runCli(['node', 'cli.ts', 'query', 'dependencies', 'sym']);
    expect(process.exitCode).toBe(0);

    queryServiceMock.path.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 's',
        from: { id: 'a', name: 'a', location: { filePath: 'a.ts' } },
        to: { id: 'b', name: 'b', location: { filePath: 'b.ts' } },
        path: { status: 'found', nodes: [] },
      },
    });
    await runCli(['node', 'cli.ts', 'query', 'path', 'a', 'b']);
    expect(process.exitCode).toBe(0);

    queryServiceMock.evidence.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 's',
        evidence: {
          node: { id: 'n', name: 'sym', location: { filePath: 'f.ts' } },
          incoming: [],
          outgoing: [],
        },
      },
    });
    await runCli(['node', 'cli.ts', 'query', 'evidence', 'sym']);
    expect(process.exitCode).toBe(0);

    await runCli(['node', 'cli.ts', 'explain', 'sym', '--no-model']);
    expect(process.exitCode).toBe(0);

    await runCli([
      'node',
      'cli.ts',
      'analyze',
      'impact',
      'sym',
      '--no-model',
    ]);
    expect(process.exitCode).toBe(0);
  });
});