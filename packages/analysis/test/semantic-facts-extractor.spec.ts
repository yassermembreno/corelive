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
    // Nested proxytrust bodies must not leak literal returns to outer.
    expect(facts!.returns.some((r) => r.kind === 'literal' && r.text === 'true')).toBe(
      false,
    );
    expect(facts!.returns.some((r) => r.kind === 'literal' && r.text === 'false')).toBe(
      false,
    );
  });

  it('does not attribute nested function returns to the outer symbol', () => {
    const facts = extractSemanticFacts({
      symbolId: 'outer',
      filePath: 'outer.js',
      content: `
function outer() {
  return function inner() {
    return true;
  };
}
`,
      startLine: 2,
      symbolName: 'outer',
    });
    expect(facts!.returns.map((r) => r.kind)).toEqual(['function']);
    expect(facts!.returns.some((r) => r.text === 'true')).toBe(false);
  });

  it('keeps curried arrow returns as function, not inner identifier', () => {
    const facts = extractSemanticFacts({
      symbolId: 'createHandler',
      filePath: 'h.js',
      content: 'const createHandler = () => (request) => request.id;\n',
      startLine: 1,
      symbolName: 'createHandler',
    });
    expect(facts!.returns.some((r) => r.kind === 'function')).toBe(true);
    expect(facts!.returns.some((r) => r.text === 'request.id')).toBe(false);
  });

  it('records map callback as call without taking callback returns', () => {
    const facts = extractSemanticFacts({
      symbolId: 'process',
      filePath: 'p.js',
      content: `
function process(items) {
  return items.map(item => item.value);
}
`,
      startLine: 2,
      symbolName: 'process',
    });
    expect(facts!.returns.some((r) => r.kind === 'external_call' || r.kind === 'call')).toBe(
      true,
    );
    expect(facts!.calls.some((c) => c.callee.includes('map'))).toBe(true);
    expect(facts!.returns.some((r) => r.text === 'item.value')).toBe(false);
  });

  it('distinguishes nested function return vs externalFactory call', () => {
    const facts = extractSemanticFacts({
      symbolId: 'check',
      filePath: 'c.js',
      content: `
function check(value) {
  if (value) return () => true;
  return externalFactory(value);
}
`,
      startLine: 2,
      symbolName: 'check',
    });
    expect(facts!.returns.some((r) => r.kind === 'function')).toBe(true);
    expect(
      facts!.returns.some(
        (r) => r.kind === 'external_call' && r.callee?.includes('externalFactory'),
      ),
    ).toBe(true);
    expect(facts!.returns.some((r) => r.kind === 'literal' && r.text === 'true')).toBe(
      false,
    );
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

  it('resolves assignment-style exports from an absolute-startLine excerpt slice', () => {
    const full = `// header
exports.compileTrust = function(val) {
  if (typeof val === 'function') return val;
  if (val === true) return function(){ return true };
  return proxyaddr.compile(val || []);
};
`;
    const lines = full.split(/\n/);
    // Simulate SourceEvidenceTool slice: absolute startLine=2, content begins at that line.
    const slice = lines.slice(1).join('\n');
    const facts = extractSemanticFacts({
      symbolId: 'n_ct',
      filePath: 'lib/utils.js',
      content: slice,
      startLine: 2,
      endLine: 6,
      symbolName: 'compileTrust()',
      nodeType: 'FUNCTION',
    });
    expect(facts!.parameters.map((p) => p.name)).toEqual(['val']);
    expect(facts!.returns.some((r) => r.kind === 'external_call')).toBe(true);
    expect(facts!.returns.some((r) => r.kind === 'literal')).toBe(false);
  });

  it('resolves simple identifier assignment functions by name', () => {
    const facts = extractSemanticFacts({
      symbolId: 'n',
      filePath: 'f.js',
      content: 'foo = function(x) { return x; };\n',
      startLine: 1,
      symbolName: 'foo',
    });
    expect(facts!.parameters.map((p) => p.name)).toEqual(['x']);
    expect(facts!.returns.some((r) => r.kind === 'identifier')).toBe(true);
  });
});
