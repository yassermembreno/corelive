import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { extractSemanticFacts } from '../../src/tools/semantic-facts-extractor.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(
  join(here, '../fixtures/express-compile-trust.js'),
  'utf8',
);

describe('golden: compileTrust semantic facts', () => {
  const facts = extractSemanticFacts({
    symbolId: 'compileTrust',
    filePath: 'lib/utils.js',
    content: FIXTURE,
    startLine: 8,
    symbolName: 'compileTrust',
  });

  it('extracts parameter val', () => {
    expect(facts).not.toBeNull();
    expect(facts!.parameters.map((p) => p.name)).toEqual(['val']);
  });

  it('captures primary branches including typeof function, true, number, string', () => {
    const conditions = facts!.branches
      .filter((b) => b.kind === 'if')
      .map((b) => b.conditionText ?? '');
    expect(conditions.some((c) => c.includes("typeof val === 'function'"))).toBe(
      true,
    );
    expect(conditions.some((c) => c.includes('val === true'))).toBe(true);
    expect(conditions.some((c) => c.includes("typeof val === 'number'"))).toBe(
      true,
    );
    expect(conditions.some((c) => c.includes("typeof val === 'string'"))).toBe(
      true,
    );
  });

  it('records hop-count comparison only inside nested function text, not as outer return literal', () => {
    // Outer returns the function expression; i < val lives inside nested body.
    expect(
      facts!.returns.some((r) => r.kind === 'function' && /i\s*<\s*val/.test(r.text)),
    ).toBe(true);
    expect(facts!.returns.some((r) => r.kind === 'literal')).toBe(false);
  });

  it('records comma-split / map transformation on string path', () => {
    expect(
      facts!.transformations.some(
        (t) => t.target === 'val' && /split/.test(t.expressionText),
      ),
    ).toBe(true);
    expect(facts!.calls.some((c) => /split|map/.test(c.callee))).toBe(true);
  });

  it('delegates to proxyaddr.compile with external_call limitation', () => {
    expect(
      facts!.returns.some(
        (r) =>
          r.kind === 'external_call' &&
          (r.callee?.includes('proxyaddr.compile') ?? false),
      ),
    ).toBe(true);
    expect(
      facts!.limitations.some((l) => /proxyaddr\.compile/i.test(l)),
    ).toBe(true);
  });

  it('never leaks nested proxytrust boolean returns to outer facts', () => {
    const kinds = facts!.returns.map((r) => r.kind);
    expect(kinds).toContain('identifier');
    expect(kinds).toContain('function');
    expect(kinds).toContain('external_call');
    expect(kinds).not.toContain('literal');
  });
});

describe('golden: additional structured semantic cases', () => {
  it('conditional returns with external fallback', () => {
    const facts = extractSemanticFacts({
      symbolId: 'pick',
      filePath: 'pick.js',
      content: `
function pick(flag, value) {
  if (flag) return value;
  return load(value);
}
`,
      startLine: 2,
      symbolName: 'pick',
    });
    expect(facts!.parameters.map((p) => p.name)).toEqual(['flag', 'value']);
    expect(facts!.returns.some((r) => r.kind === 'identifier')).toBe(true);
    expect(facts!.returns.some((r) => r.kind === 'external_call')).toBe(true);
  });

  it('variable transformation then return', () => {
    const facts = extractSemanticFacts({
      symbolId: 'norm',
      filePath: 'norm.js',
      content: `
function norm(input) {
  let out = input.trim();
  out = out.toLowerCase();
  return out;
}
`,
      startLine: 2,
      symbolName: 'norm',
    });
    expect(facts!.transformations.length).toBeGreaterThanOrEqual(1);
    expect(facts!.returns.some((r) => r.kind === 'identifier' && r.text === 'out')).toBe(
      true,
    );
  });
});
