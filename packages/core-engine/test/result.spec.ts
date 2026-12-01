import { describe, expect, it } from 'vitest';

import { err, ok } from '../src/result.js';

describe('result helpers', () => {
  it('wraps values in ok', () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
  });

  it('wraps errors in err', () => {
    expect(err({ code: 'TEST' })).toEqual({
      ok: false,
      error: { code: 'TEST' },
    });
  });
});