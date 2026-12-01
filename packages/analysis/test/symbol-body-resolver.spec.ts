import { describe, expect, it } from 'vitest';

import { NodeType } from '@corelive/domain';

import { resolveSymbolBody } from '../src/tools/symbol-body-resolver.js';

describe('resolveSymbolBody', () => {
  it('resolves a full function body from startLine', () => {
    const content = [
      'export function gamma(flag: boolean): boolean {',
      '  if (flag) {',
      '    return true;',
      '  }',
      '  return false;',
      '}',
      '',
    ].join('\n');

    const match = resolveSymbolBody({
      filePath: 'src/gamma.ts',
      content,
      startLine: 1,
      symbolName: 'gamma',
      nodeType: NodeType.FUNCTION,
    });
    expect(match).not.toBeNull();
    expect(match!.startLine).toBe(1);
    expect(match!.endLine).toBe(6);
  });

  it('resolves compileTrust-style JS function', () => {
    const content = [
      'exports.compileTrust = function(val) {',
      "  if (typeof val === 'function') return val;",
      "  if (val === true) return function(){ return true };",
      '  return function(){ return false };',
      '};',
      '',
    ].join('\n');

    const match = resolveSymbolBody({
      filePath: 'lib/utils.js',
      content,
      startLine: 1,
      symbolName: 'compileTrust()',
      nodeType: NodeType.FUNCTION,
    });
    expect(match).not.toBeNull();
    expect(match!.startLine).toBe(1);
    expect(match!.endLine).toBeGreaterThanOrEqual(4);
  });

  it('returns null for unsupported extensions', () => {
    const match = resolveSymbolBody({
      filePath: 'Main.java',
      content: 'class Main {}',
      startLine: 1,
      symbolName: 'Main',
    });
    expect(match).toBeNull();
  });

  it('returns null when startLine does not match a declaration', () => {
    const content = 'export function alpha() {\n  return 1;\n}\n';
    const match = resolveSymbolBody({
      filePath: 'src/a.ts',
      content,
      startLine: 99,
      symbolName: 'alpha',
    });
    expect(match).toBeNull();
  });
});
