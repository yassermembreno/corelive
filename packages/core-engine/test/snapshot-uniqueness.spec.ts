import { describe, expect, it } from 'vitest';

import {
  SNAPSHOT_UNIQUENESS_COLUMNS,
  SNAPSHOT_UNIQUENESS_SQL,
  snapshotUniquenessKey,
  type SnapshotUniquenessKey,
} from '../src/persistence/snapshot-uniqueness.js';

describe('snapshot uniqueness', () => {
  it('exposes the column list and SQL fragment', () => {
    expect(SNAPSHOT_UNIQUENESS_COLUMNS).toEqual([
      'source_id',
      'content_fingerprint',
      'extractor',
      'extractor_version',
      'canonical_schema_version',
    ]);
    expect(SNAPSHOT_UNIQUENESS_SQL).toContain('UNIQUE');
    expect(SNAPSHOT_UNIQUENESS_SQL).toContain('source_id');
  });

  it('returns the same uniqueness key object', () => {
    const key: SnapshotUniquenessKey = {
      sourceId: 'src_a',
      contentFingerprint: 'fp',
      extractor: 'graphify',
      extractorVersion: '1',
      canonicalSchemaVersion: '1',
    };
    expect(snapshotUniquenessKey(key)).toBe(key);
  });
});