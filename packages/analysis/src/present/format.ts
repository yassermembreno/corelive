import { EdgeType } from '@corelive/domain';

import { describeRelation } from './relation-phrases.js';

export type ReachLike = {
  nodeId: string;
  name: string;
  depth: number;
  edgeType: EdgeType | string;
  pathEdgeIds?: string[];
};

export type GroupedReach = {
  name: string;
  depth: number;
  edgeType: EdgeType | string;
  count: number;
  nodeIds: string[];
};

export function formatLocation(
  filePath: string,
  startLine?: number,
  endLine?: number,
): string {
  if (startLine != null && endLine != null && endLine !== startLine) {
    return `${filePath}:${startLine}-${endLine}`;
  }
  if (startLine != null) {
    return `${filePath}:${startLine}`;
  }
  return filePath || '(ubicación desconocida)';
}

export function groupReaches(reaches: readonly ReachLike[]): GroupedReach[] {
  const map = new Map<string, GroupedReach>();
  for (const r of reaches) {
    const key = `${r.name}\0${r.depth}\0${r.edgeType}`;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      existing.nodeIds.push(r.nodeId);
    } else {
      map.set(key, {
        name: r.name,
        depth: r.depth,
        edgeType: r.edgeType,
        count: 1,
        nodeIds: [r.nodeId],
      });
    }
  }
  return [...map.values()].sort(
    (a, b) => a.depth - b.depth || a.name.localeCompare(b.name),
  );
}

export function formatGroupedReach(group: GroupedReach, debug: boolean): string {
  const relation = describeRelation(group.edgeType, group.depth);
  const label =
    group.count === 1
      ? group.name
      : `${group.count} componentes llamados ${group.name}`;
  const ids =
    debug && group.nodeIds.length > 0
      ? ` [${group.nodeIds.join(', ')}]`
      : '';
  return `- ${label}: ${relation}.${ids}`;
}

export type EvidenceLike = {
  id?: string;
  filePath?: string;
  location?: string;
  origin?: string;
  source?: string;
  availability?: string;
};

/** Dedupe evidence lines by filePath+location (+ availability when present). */
export function dedupeEvidenceLines(
  records: readonly EvidenceLike[],
  debug: boolean,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();

  for (const e of records) {
    const loc = e.filePath
      ? e.location
        ? `${e.filePath} (${e.location})`
        : e.filePath
      : e.location ?? (e.origin ? `origen:${e.origin}` : '(sin ubicación)');
    const key = `${e.filePath ?? ''}|${e.location ?? ''}|${e.availability ?? ''}|${e.origin ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const avail =
      e.availability === 'incomplete'
        ? ' [parcial]'
        : e.availability === 'missing'
          ? ' [ausente]'
          : '';
    const idPart = debug && e.id ? ` ${e.id}` : '';
    lines.push(`- ${loc}${avail}${idPart}`);
  }
  return lines;
}
