import { createHash } from 'node:crypto';
import { existsSync, realpathSync, readFileSync, lstatSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { computeContentFingerprint } from '@corelive/core-engine';
import type { KnowledgeSnapshot, NodeType } from '@corelive/domain';

import type { AnalysisLimits } from '../contracts/limits.js';
import {
  isJsOrTsPath,
  resolveSymbolBody,
} from './symbol-body-resolver.js';

export type SourceEvidenceStatus = 'verified' | 'partial' | 'unavailable';

export type SourceEvidenceResult = {
  status: SourceEvidenceStatus;
  filePath?: string;
  startLine?: number;
  endLine?: number;
  snapshotId: string;
  content?: string;
  reason?: string;
  truncated?: boolean;
  /** True when endLine was recovered via AST rather than the snapshot. */
  resolvedViaAst?: boolean;
};

export type SourceEvidenceRequest = {
  snapshot: KnowledgeSnapshot;
  filePath: string;
  startLine?: number;
  endLine?: number;
  symbolName?: string;
  nodeType?: NodeType | string;
  repositoryRoot: string;
  limits: Pick<AnalysisLimits, 'maxSourceLines' | 'maxSourceChars'>;
};

function toPosix(pathValue: string): string {
  return pathValue.replace(/\\/g, '/');
}

function tryRealpath(pathValue: string): string {
  try {
    if (existsSync(pathValue)) {
      return realpathSync(pathValue);
    }
  } catch {
    // Fall through.
  }
  return resolve(pathValue);
}

/** True when candidate is the root or a path inside it after resolving symlinks. */
export function isPathInsideRoot(root: string, candidate: string): boolean {
  const rootReal = tryRealpath(root);
  const candidateReal = tryRealpath(candidate);
  const rel = relative(rootReal, candidateReal);
  if (rel === '') {
    return true;
  }
  if (isAbsolute(rel)) {
    return false;
  }
  const posix = toPosix(rel);
  return posix !== '..' && !posix.startsWith('../');
}

function hasUnsafeSegments(relativePath: string): boolean {
  if (relativePath.includes('\0')) {
    return true;
  }
  const parts = toPosix(relativePath).split('/');
  return parts.some((p) => p === '..' || p === '');
}

function unavailable(
  snapshotId: string,
  reason: string,
  extras: Partial<SourceEvidenceResult> = {},
): SourceEvidenceResult {
  return {
    status: 'unavailable',
    snapshotId,
    reason,
    ...extras,
  };
}

function sliceLines(
  content: string,
  startLine: number,
  endLine: number,
  limits: Pick<AnalysisLimits, 'maxSourceLines' | 'maxSourceChars'>,
): { text: string; truncated: boolean; endLineUsed: number } {
  const lines = content.split(/\r?\n/);
  const startIdx = Math.max(0, startLine - 1);
  const endIdxExclusive = Math.min(lines.length, endLine);
  let slice = lines.slice(startIdx, endIdxExclusive);
  let truncated = false;

  if (slice.length > limits.maxSourceLines) {
    slice = slice.slice(0, limits.maxSourceLines);
    truncated = true;
  }

  let text = slice.join('\n');
  if (text.length > limits.maxSourceChars) {
    text = text.slice(0, limits.maxSourceChars);
    truncated = true;
  }

  const endLineUsed = startLine + slice.length - 1;
  return { text, truncated, endLineUsed };
}

function buildExcerpt(
  snapshotId: string,
  filePath: string,
  content: string,
  startLine: number,
  endLine: number,
  limits: Pick<AnalysisLimits, 'maxSourceLines' | 'maxSourceChars'>,
  extras: Partial<SourceEvidenceResult> = {},
): SourceEvidenceResult {
  const { text, truncated, endLineUsed } = sliceLines(
    content,
    startLine,
    endLine,
    limits,
  );
  return {
    snapshotId,
    filePath,
    startLine,
    endLine: endLineUsed,
    content: text,
    truncated: truncated || undefined,
    resolvedViaAst: extras.resolvedViaAst,
    status: truncated ? 'partial' : 'verified',
    reason: truncated
      ? 'TRUNCATED: source excerpt exceeded configured line or character limits.'
      : undefined,
  };
}

/**
 * Controlled source retrieval for explain enrichment.
 * Requires an explicit repository root; never invents path ↔ snapshot bindings.
 */
export class SourceEvidenceTool {
  async retrieve(request: SourceEvidenceRequest): Promise<SourceEvidenceResult> {
    const { snapshot, limits } = request;
    const snapshotId = snapshot.id;
    const root = resolve(request.repositoryRoot);

    if (!existsSync(root)) {
      return unavailable(snapshotId, 'REPO_NOT_FOUND: repository root does not exist.');
    }

    let fingerprint: string;
    try {
      fingerprint = await computeContentFingerprint(root);
    } catch (error) {
      return unavailable(
        snapshotId,
        `FINGERPRINT_ERROR: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (fingerprint !== snapshot.identity.contentFingerprint) {
      return unavailable(
        snapshotId,
        'SNAPSHOT_MISMATCH: repository content fingerprint does not match the indexed snapshot.',
        { filePath: request.filePath },
      );
    }

    const filePath = request.filePath;
    if (!filePath || !filePath.trim()) {
      return unavailable(snapshotId, 'FILE_PATH_MISSING: node has no filePath.');
    }
    if (isAbsolute(filePath) || hasUnsafeSegments(filePath)) {
      return unavailable(
        snapshotId,
        'PATH_ESCAPE: filePath must be a relative path without traversal.',
        { filePath },
      );
    }

    const absolute = join(root, ...toPosix(filePath).split('/'));
    if (!isPathInsideRoot(root, absolute)) {
      return unavailable(
        snapshotId,
        'PATH_ESCAPE: resolved path escapes the repository root.',
        { filePath },
      );
    }

    try {
      const stat = lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        if (!isPathInsideRoot(root, absolute)) {
          return unavailable(
            snapshotId,
            'PATH_ESCAPE: symlink target escapes the repository root.',
            { filePath },
          );
        }
      }
    } catch {
      return unavailable(snapshotId, 'FILE_NOT_FOUND: source file does not exist.', {
        filePath,
      });
    }

    if (!existsSync(absolute) || !isPathInsideRoot(root, absolute)) {
      return unavailable(
        snapshotId,
        'PATH_ESCAPE: resolved path escapes the repository root.',
        { filePath },
      );
    }

    let content: string;
    try {
      content = readFileSync(absolute, 'utf8');
    } catch (error) {
      return unavailable(
        snapshotId,
        `FILE_READ_ERROR: ${error instanceof Error ? error.message : String(error)}`,
        { filePath },
      );
    }

    const startLine = request.startLine;
    let endLine = request.endLine;
    let resolvedViaAst = false;

    if (startLine == null) {
      return {
        status: 'unavailable',
        snapshotId,
        filePath,
        reason:
          'RANGE_UNAVAILABLE: no reliable startLine; refusing to invent source bounds.',
      };
    }

    if ((endLine == null || endLine < startLine) && isJsOrTsPath(filePath)) {
      const match = resolveSymbolBody({
        filePath,
        content,
        startLine,
        symbolName: request.symbolName,
        nodeType: request.nodeType,
      });
      if (match && match.endLine >= match.startLine) {
        endLine = match.endLine;
        resolvedViaAst = true;
      }
    }

    if (endLine == null || endLine < startLine) {
      const { text, truncated, endLineUsed } = sliceLines(
        content,
        startLine,
        startLine,
        limits,
      );
      return {
        status: 'partial',
        snapshotId,
        filePath,
        startLine,
        endLine: endLineUsed,
        content: text,
        truncated,
        reason:
          'RANGE_PARTIAL: only startLine is known; end of symbol was not inferred.',
      };
    }

    return buildExcerpt(snapshotId, filePath, content, startLine, endLine, limits, {
      resolvedViaAst: resolvedViaAst || undefined,
    });
  }
}

/** Hash helper kept for tests that assert content provenance without reading disk twice. */
export function hashSourceContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function resolveSafeRepoPath(
  repositoryRoot: string,
  relativeFilePath: string,
): string | null {
  if (
    !relativeFilePath ||
    isAbsolute(relativeFilePath) ||
    hasUnsafeSegments(relativeFilePath)
  ) {
    return null;
  }
  const absolute = join(
    resolve(repositoryRoot),
    ...toPosix(relativeFilePath).split('/').filter(Boolean),
  );
  if (!isPathInsideRoot(repositoryRoot, absolute)) {
    return null;
  }
  return absolute.split(sep).join(sep);
}
