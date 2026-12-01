import { describe, expect, it } from 'vitest';

import { resolveGraphifyOutputBase } from '../src/graphify/graphify-source-indexer.js';
import { validateGraphifySchema } from '../src/graphify/validation/graphify-schema-validator.js';

describe('resolveGraphifyOutputBase', () => {
  it('falls back to dirname when realpath fails', () => {
    const missing = '/tmp/corelive-missing-repo-xyz/repo';
    expect(resolveGraphifyOutputBase(missing)).toBe(
      '/tmp/corelive-missing-repo-xyz',
    );
  });
});

describe('validateGraphifySchema string guards', () => {
  it('rejects empty strings on required node fields', () => {
    expect(() =>
      validateGraphifySchema({
        nodes: [{ id: '', label: 'A' }],
        edges: [],
      }),
    ).toThrow(/Expected non-empty string/);
  });
});