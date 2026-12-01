import { EdgeType, type NodeType } from '@corelive/domain';

import type {
  EvidenceRecord,
  Limitation,
} from '../contracts/analysis-report.js';
import type { TypedReach } from '../tools/dependency-tool.js';
import type { SourceEvidenceResult } from '../tools/source-evidence-tool.js';
import { dedupeEvidenceLines, type EvidenceLike } from '../present/format.js';

export type UnderstandingSymbol = {
  name: string;
  type: NodeType | string;
  filePath: string;
  startLine?: number;
  endLine?: number;
  id?: string;
};

export type UnderstandingCoverage = {
  truncated: boolean;
  maxDepth: number;
  edgeTypesApplied: readonly EdgeType[] | readonly string[];
};

export type UnderstandingContext = {
  symbol: UnderstandingSymbol;
  sourceEvidence: SourceEvidenceResult | null;
  incoming: {
    callers: TypedReach[];
    moduleBindings: TypedReach[];
    references: TypedReach[];
  };
  outgoing: Record<string, TypedReach[]>;
  evidence: EvidenceRecord[] | EvidenceLike[];
  limitations: Limitation[];
  coverage: UnderstandingCoverage;
};

export type BuildUnderstandingContextInput = {
  symbol: UnderstandingSymbol;
  sourceEvidence?: SourceEvidenceResult | null;
  incoming?: {
    callers?: TypedReach[];
    moduleBindings?: TypedReach[];
    references?: TypedReach[];
  };
  outgoing?: Record<string, TypedReach[]>;
  evidence?: Array<EvidenceRecord | EvidenceLike>;
  limitations?: Limitation[];
  coverage: UnderstandingCoverage;
};

/**
 * Assemble a shared understanding context without inventing graph relations.
 */
export function buildUnderstandingContext(
  input: BuildUnderstandingContextInput,
): UnderstandingContext {
  return {
    symbol: input.symbol,
    sourceEvidence: input.sourceEvidence ?? null,
    incoming: {
      callers: input.incoming?.callers ?? [],
      moduleBindings: input.incoming?.moduleBindings ?? [],
      references: input.incoming?.references ?? [],
    },
    outgoing: input.outgoing ?? {},
    evidence: input.evidence ?? [],
    limitations: input.limitations ?? [],
    coverage: input.coverage,
  };
}

export function formatUnderstandingEvidence(
  ctx: UnderstandingContext,
  debug: boolean,
): string[] {
  return dedupeEvidenceLines(ctx.evidence, debug);
}
