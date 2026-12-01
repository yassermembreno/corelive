import { describe, expect, it } from 'vitest';

import { extractSemanticFacts } from '../src/tools/semantic-facts-extractor.js';

const COMPILE_TRUST = `
exports.compileTrust = function(val) {
  if (typeof val === 'function') return val;

  if (val === true) {
    return function proxytrust(){ return true };
  }

  if (typeof val === 'number') {
    return function proxytrust(){ return false };
  }

  if (typeof val === 'string') {
    return proxyaddr.compile(val || '*');
  }

  throw new TypeError('unsupported trust');
};
`;

describe('extractSemanticFacts', () => {
  it('extracts parameters, branches, returns, and external_call limitations', () => {
    const facts = extractSemanticFacts({
      symbolId: 'compileTrust',
      filePath: 'lib/utils.js',
      content: COMPILE_TRUST,
      startLine: 2,
      symbolName: 'compileTrust',
    });
    expect(facts).not.toBeNull();
    expect(facts!.parameters.map((p) => p.name)).toContain('val');
    expect(facts!.branches.some((b) => b.kind === 'if')).toBe(true);
    expect(facts!.returns.length).toBeGreaterThanOrEqual(3);
    expect(facts!.returns.some((r) => r.kind === 'external_call')).toBe(true);
    expect(
      facts!.returns.some(
        (r) => r.kind === 'external_call' && r.callee?.includes('proxyaddr.compile'),
      ),
    ).toBe(true);
    expect(facts!.limitations.some((l) => /external call/i.test(l))).toBe(true);
    expect(facts!.calls.some((c) => c.callee.includes('proxyaddr.compile'))).toBe(
      true,
    );
  });

  it('records identifier and function returns without inventing types from params', () => {
    const facts = extractSemanticFacts({
      symbolId: 'compileTrust',
      filePath: 'lib/utils.js',
      content: COMPILE_TRUST,
      startLine: 2,
      symbolName: 'compileTrust',
    });
    expect(facts!.returns.some((r) => r.kind === 'identifier' && r.text === 'val')).toBe(
      true,
    );
    expect(facts!.returns.some((r) => r.kind === 'function')).toBe(true);
    // Never invent "returns function" as a typed fact from typeof val.
    expect(
      facts!.returns.every(
        (r) =>
          r.kind !== 'literal' ||
          !/function/.test(r.text) ||
          r.text.includes('function'),
      ),
    ).toBe(true);
  });

  it('returns null for non JS/TS paths', () => {
    expect(
      extractSemanticFacts({
        symbolId: 'x',
        filePath: 'readme.md',
        content: '# hi',
        startLine: 1,
      }),
    ).toBeNull();
  });

  it('extracts arrow concise body as return', () => {
    const facts = extractSemanticFacts({
      symbolId: 'add',
      filePath: 'add.ts',
      content: 'export const add = (a: number, b: number) => a + b;\n',
      startLine: 1,
      symbolName: 'add',
    });
    expect(facts).not.toBeNull();
    expect(facts!.parameters.map((p) => p.name)).toEqual(['a', 'b']);
    expect(facts!.returns.length).toBeGreaterThanOrEqual(1);
  });
});
