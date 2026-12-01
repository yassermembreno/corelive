import { describe, expect, it } from 'vitest';

import {
  createEvidenceId,
  createSnapshotId,
} from '../src/ids/create-id.js';

describe('createSnapshotId', () => {
  it('returns a snap_ prefixed uuid', () => {
    const id = createSnapshotId();
    expect(id).toMatch(/^snap_[0-9a-f-]{36}$/i);
  });

  it('generates unique values', () => {
    expect(createSnapshotId()).not.toBe(createSnapshotId());
  });
});

describe('createEvidenceId', () => {
  it('returns an ev_ prefixed uuid', () => {
    const id = createEvidenceId();
    expect(id).toMatch(/^ev_[0-9a-f-]{36}$/i);
  });

  it('generates unique values', () => {
    expect(createEvidenceId()).not.toBe(createEvidenceId());
  });
});