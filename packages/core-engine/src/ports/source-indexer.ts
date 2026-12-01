import type { KnowledgeSnapshot, SourceIdentity } from '@corelive/domain';

import type { IndexWarning } from './index-outcome.js';

export interface IndexSourceRequest {
  sourcePath: string;
  /**
   * When set, on index failure copy Graphify `graph.json` (if present) into
   * this directory before temp cleanup. Success path still deletes the temp dir.
   */
  keepExtractOnFailureDir?: string;
}

export interface ExtractionDescriptor {
  extractor: 'graphify';
  extractorVersion: string;
  canonicalSchemaVersion: string;
  durationMs: number;
}

export interface SourceIndexResult {
  snapshot: KnowledgeSnapshot;
  identity: SourceIdentity;
  warnings: IndexWarning[];
  extraction: ExtractionDescriptor;
}

export interface SourceIndexer {
  index(request: IndexSourceRequest): Promise<SourceIndexResult>;
}
