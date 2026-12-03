import { describe, expect, it } from 'vitest';

import { NodeType } from '@corelive/domain';

import { extractSemanticFacts } from '../../src/tools/semantic-facts-extractor.js';
import { resolveSymbolBody } from '../../src/tools/symbol-body-resolver.js';

/**
 * T3 — AST coordinates and provenance.
 * Excerpt content uses local line 1 = first excerpt line while startLine
 * is the absolute file line. All emitted coordinates must be absolute.
 */

const PAD = Array.from({ length: 193 }, (_, i) => `// pad ${i + 1}`).join('\n');

const TARGET_BODY = `exports.compileTrust = function(val) {
  if (typeof val === 'function') return val;
  if (val === true) {
    return function proxytrust(){ return true };
  }
  if (typeof val === 'string') {
    return proxyaddr.compile(val || '*');
  }
  throw new TypeError('unsupported trust');
};`;

describe('T3 AST coordinates and provenance', () => {
  it('uses absolute coordinates for full file', () => {
    const content = `${PAD}\n${TARGET_BODY}\n`;
    const facts = extractSemanticFacts({
      symbolId: 'compileTrust',
      filePath: 'lib/utils.js',
      content,
      startLine: 194,
      symbolName: 'compileTrust',
      nodeType: NodeType.FUNCTION,
    });
    expect(facts).not.toBeNull();
    expect(facts!.sourceRange.startLine).toBe(194);
    expect(facts!.parameters.map((p) => p.name)).toContain('val');
    for (const b of facts!.branches) {
      expect(b.startLine).toBeGreaterThanOrEqual(194);
    }
    for (const r of facts!.returns) {
      expect(r.startLine).toBeGreaterThanOrEqual(194);
    }
    for (const c of facts!.calls) {
      expect(c.startLine).toBeGreaterThanOrEqual(194);
    }
    // Nested proxytrust literal returns must not leak
    expect(facts!.returns.some((r) => r.kind === 'literal' && r.text === 'true')).toBe(
      false,
    );
  });

  it('uses absolute coordinates for excerpt that begins at line 194', () => {
    const excerpt = `${TARGET_BODY}\n`;
    const facts = extractSemanticFacts({
      symbolId: 'compileTrust',
      filePath: 'lib/utils.js',
      content: excerpt,
      startLine: 194,
      endLine: 205,
      symbolName: 'compileTrust',
      nodeType: NodeType.FUNCTION,
    });
    expect(facts).not.toBeNull();
    expect(facts!.parameters.map((p) => p.name)).toContain('val');
    // Absolute, not excerpt-local (1)
    expect(facts!.sourceRange.startLine).toBe(194);
    for (const b of facts!.branches) {
      expect(b.startLine).toBeGreaterThanOrEqual(194);
      expect(b.startLine).not.toBe(1);
    }
    for (const r of facts!.returns) {
      expect(r.startLine).toBeGreaterThanOrEqual(194);
    }
    for (const c of facts!.calls) {
      expect(c.startLine).toBeGreaterThanOrEqual(194);
    }
  });

  it('resolves assignment-exported function', () => {
    const content = 'exports.foo = function(x) {\n  return x + 1;\n};\n';
    const body = resolveSymbolBody({
      filePath: 'lib/x.js',
      content,
      startLine: 1,
      symbolName: 'foo',
      nodeType: NodeType.FUNCTION,
    });
    expect(body).not.toBeNull();
    expect(body!.startLine).toBe(1);
    expect(body!.endLine).toBeGreaterThanOrEqual(3);

    const facts = extractSemanticFacts({
      symbolId: 'foo',
      filePath: 'lib/x.js',
      content,
      startLine: 1,
      symbolName: 'foo',
    });
    expect(facts!.parameters.map((p) => p.name)).toEqual(['x']);
    expect(facts!.returns.length).toBeGreaterThanOrEqual(1);
  });

  it('does not attribute nested function returns to the outer symbol', () => {
    const facts = extractSemanticFacts({
      symbolId: 'outer',
      filePath: 'o.js',
      content: `function outer(a) {
  function nested(b) {
    return b * 2;
  }
  if (a) return nested(a);
  return 0;
}
`,
      startLine: 1,
      symbolName: 'outer',
    });
    expect(facts!.returns.some((r) => r.text === 'b * 2')).toBe(false);
    expect(facts!.returns.some((r) => r.kind === 'literal' && r.text === '0')).toBe(
      true,
    );
  });

  it('resolves arrow functions with absolute coords on excerpt', () => {
    const pad = Array.from({ length: 9 }, () => '// pad').join('\n');
    const full = `${pad}\nexport const add = (a, b) => a + b;\n`;
    const excerpt = 'export const add = (a, b) => a + b;\n';
    const facts = extractSemanticFacts({
      symbolId: 'add',
      filePath: 'add.ts',
      content: excerpt,
      startLine: 10,
      symbolName: 'add',
    });
    expect(facts).not.toBeNull();
    expect(facts!.sourceRange.startLine).toBe(10);
    expect(facts!.parameters.map((p) => p.name)).toEqual(['a', 'b']);
    for (const r of facts!.returns) {
      expect(r.startLine).toBeGreaterThanOrEqual(10);
    }
    // Sanity: full-file path also works
    const fullFacts = extractSemanticFacts({
      symbolId: 'add',
      filePath: 'add.ts',
      content: full,
      startLine: 10,
      symbolName: 'add',
    });
    expect(fullFacts!.sourceRange.startLine).toBe(10);
  });

  it('signals limitation when fragment is truncated mid-function', () => {
    const truncated = `exports.compileTrust = function(val) {
  if (typeof val === 'function') return val;
  if (val === true) {
    return function proxytrust(){ return true };
  // truncated before remaining branches
`;
    const facts = extractSemanticFacts({
      symbolId: 'compileTrust',
      filePath: 'lib/utils.js',
      content: truncated,
      startLine: 194,
      endLine: 198,
      symbolName: 'compileTrust',
    });
    expect(facts).not.toBeNull();
    // Incomplete parse / truncated body must be signaled
    const limited =
      facts!.limitations.length > 0 ||
      (facts!.branches.length < 2 && facts!.returns.length < 2);
    expect(limited).toBe(true);
  });
});
