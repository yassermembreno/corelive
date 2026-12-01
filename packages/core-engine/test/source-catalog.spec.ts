import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  lookupOrAssignCatalogSourceId,
  resolveDefaultCatalogPath,
} from '../src/source-identity/source-catalog.js';

describe('resolveDefaultCatalogPath', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses CORELIVE_DATA_DIR when set', () => {
    vi.stubEnv('CORELIVE_DATA_DIR', '/tmp/corelive-data');
    expect(resolveDefaultCatalogPath()).toBe(
      '/tmp/corelive-data/source-catalog.json',
    );
  });
});

describe('lookupOrAssignCatalogSourceId', () => {
  it('reuses an existing catalog entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-catalog-'));
    const catalogPath = join(root, 'catalog.json');

    try {
      await writeFile(
        catalogPath,
        JSON.stringify({ [root]: 'src_existing' }, null, 2),
      );
      const id = await lookupOrAssignCatalogSourceId(root, catalogPath);
      expect(id).toBe('src_existing');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('assigns and persists a new id when missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-catalog-'));
    const catalogPath = join(root, 'nested/catalog.json');
    const absolutePath = join(root, 'project');

    try {
      const first = await lookupOrAssignCatalogSourceId(
        absolutePath,
        catalogPath,
      );
      const second = await lookupOrAssignCatalogSourceId(
        absolutePath,
        catalogPath,
      );
      expect(first).toMatch(/^src_[0-9a-f]{32}$/);
      expect(second).toBe(first);

      const raw = await readFile(catalogPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, string>;
      expect(parsed[absolutePath]).toBe(first);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('treats a missing catalog file as empty', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-catalog-'));
    const catalogPath = join(root, 'missing.json');
    const absolutePath = join(root, 'repo');

    try {
      const id = await lookupOrAssignCatalogSourceId(absolutePath, catalogPath);
      expect(id).toMatch(/^src_[0-9a-f]{32}$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('treats invalid JSON arrays as an empty catalog', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-catalog-'));
    const catalogPath = join(root, 'bad.json');
    const absolutePath = join(root, 'repo');

    try {
      await writeFile(catalogPath, '[]');
      const id = await lookupOrAssignCatalogSourceId(absolutePath, catalogPath);
      expect(id).toMatch(/^src_[0-9a-f]{32}$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rethrows non-ENOENT read errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-catalog-'));
    const catalogPath = join(root, 'not-json');
    const absolutePath = join(root, 'repo');

    try {
      await writeFile(catalogPath, 'not-json{{{');
      await expect(
        lookupOrAssignCatalogSourceId(absolutePath, catalogPath),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});