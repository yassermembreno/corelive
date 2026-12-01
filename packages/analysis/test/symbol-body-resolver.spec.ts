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

  it('resolves class and arrow function bodies', () => {
    const classContent = [
      'export class Gamma {',
      '  run() {',
      '    return 1;',
      '  }',
      '}',
    ].join('\n');
    const classMatch = resolveSymbolBody({
      filePath: 'src/gamma.ts',
      content: classContent,
      startLine: 1,
      symbolName: 'Gamma',
      nodeType: NodeType.CLASS,
    });
    expect(classMatch?.endLine).toBe(5);

    const arrow = [
      'export const gamma = (x: number) => {',
      '  return x + 1;',
      '};',
    ].join('\n');
    const arrowMatch = resolveSymbolBody({
      filePath: 'src/gamma.ts',
      content: arrow,
      startLine: 1,
      symbolName: 'gamma',
      nodeType: NodeType.FUNCTION,
    });
    expect(arrowMatch?.endLine).toBe(3);
  });

  it('resolves interfaces, variables, and enums', () => {
    const iface = resolveSymbolBody({
      filePath: 'a.ts',
      content: 'export interface Gamma { x: number; }\n',
      startLine: 1,
      symbolName: 'Gamma',
      nodeType: NodeType.INTERFACE,
    });
    expect(iface?.endLine).toBe(1);

    const variable = resolveSymbolBody({
      filePath: 'a.ts',
      content: 'export const gamma = 1;\n',
      startLine: 1,
      symbolName: 'gamma',
      nodeType: NodeType.VARIABLE,
    });
    expect(variable?.startLine).toBe(1);

    const en = resolveSymbolBody({
      filePath: 'a.ts',
      content: 'export enum Gamma { A, B }\n',
      startLine: 1,
      symbolName: 'Gamma',
      nodeType: NodeType.ENUM,
    });
    expect(en?.endLine).toBe(1);
  });

  it('resolves methods and JSX functions', () => {
    const classContent = [
      'class Gamma {',
      '  run(flag: boolean) {',
      '    return flag;',
      '  }',
      '}',
    ].join('\n');
    const method = resolveSymbolBody({
      filePath: 'Gamma.tsx',
      content: classContent,
      startLine: 2,
      symbolName: 'run',
      nodeType: NodeType.METHOD,
    });
    expect(method?.endLine).toBeGreaterThanOrEqual(3);

    const jsx = [
      'export function Gamma() {',
      '  return <span>ok</span>;',
      '}',
    ].join('\n');
    const jsxMatch = resolveSymbolBody({
      filePath: 'Gamma.jsx',
      content: jsx,
      startLine: 1,
      symbolName: 'Gamma',
      nodeType: NodeType.FUNCTION,
    });
    expect(jsxMatch?.endLine).toBe(3);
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
