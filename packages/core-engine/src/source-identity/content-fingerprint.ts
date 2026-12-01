import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

import { gitStdout } from './git-stdout.js';

/**
 * Content fingerprint for SourceIdentity.
 *
 * Formula (Phase 0):
 *   HEAD
 * + git diff HEAD --binary scoped to repositoryRoot
 * + content hashes of untracked files under repositoryRoot (sorted paths)
 *
 * Scoping matters when `repositoryRoot` is a subdirectory of a larger git
 * worktree (e.g. a fixture inside the CoreLive monorepo). Unrelated
 * sibling paths such as `.corelive-graphify-*` extract dirs must not flip
 * SOURCE_CHANGED_DURING_EXTRACTION.
 */
export async function computeContentFingerprint(
  repositoryRoot: string,
): Promise<string> {
  const absoluteRoot = resolve(repositoryRoot);

  const head = await gitStdout(absoluteRoot, ['rev-parse', 'HEAD']).catch(
    () => 'NO_HEAD',
  );

  const diff = await gitStdout(absoluteRoot, [
    'diff',
    'HEAD',
    '--binary',
    '--',
    '.',
  ]).catch(() => '');

  const untrackedPaths = await listUntrackedFiles(absoluteRoot);
  const untrackedEntries: string[] = [];

  for (const filePath of untrackedPaths) {
    const absolute = join(absoluteRoot, filePath);
    // Defense in depth: ignore anything that escaped the indexed root.
    if (!isPathInsideRoot(absolute, absoluteRoot)) {
      continue;
    }
    const content = await readFile(absolute);
    const fileHash = createHash('sha256').update(content).digest('hex');
    untrackedEntries.push(`${normalizeRepoPath(filePath)}:${fileHash}`);
  }

  untrackedEntries.sort();

  const payload = [
    `head:${head.trim()}`,
    `diff:${hashText(diff)}`,
    `untracked:${untrackedEntries.join('|')}`,
  ].join('\n');

  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

async function listUntrackedFiles(repositoryRoot: string): Promise<string[]> {
  // Restrict to the indexed tree. Without `-- .`, a subdirectory of a
  // monorepo would include sibling extract dirs and unrelated untracked files.
  const output = await gitStdout(repositoryRoot, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    '.',
  ]).catch(() => '');

  if (!output) {
    return [];
  }

  return output
    .split('\0')
    .map((p) => p.trim())
    .filter(Boolean)
    .map(normalizeRepoPath)
    .sort();
}

function isPathInsideRoot(absolutePath: string, root: string): boolean {
  const normalizedRoot = root.endsWith(sep) ? root : root + sep;
  return absolutePath === root || absolutePath.startsWith(normalizedRoot);
}

function normalizeRepoPath(filePath: string): string {
  return relative('.', filePath).split(sep).join('/');
}

function hashText(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
