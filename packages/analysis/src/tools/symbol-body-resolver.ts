import { extname } from 'node:path';

import ts from 'typescript';

import { NodeType } from '@corelive/domain';

const JS_TS_EXTENSIONS = new Set([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
]);

export type SymbolBodyMatch = {
  startLine: number;
  endLine: number;
};

export type ResolveSymbolBodyInput = {
  filePath: string;
  content: string;
  startLine: number;
  /** Graphify / CoreLive display name (may be `.method()` or `fn()`). */
  symbolName?: string;
  nodeType?: NodeType | string;
};

function normalizeSymbolName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  let n = name.trim();
  if (n.endsWith('()')) {
    n = n.slice(0, -2);
  }
  if (n.startsWith('.')) {
    n = n.slice(1);
  }
  return n || undefined;
}

function lineOfPos(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function nodeName(node: ts.Node): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isMethodSignature(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isPropertyDeclaration(node)
  ) {
    return node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  return undefined;
}

function isLikelyDeclaration(node: ts.Node, nodeType?: NodeType | string): boolean {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    return (
      !nodeType ||
      nodeType === NodeType.FUNCTION ||
      nodeType === NodeType.METHOD ||
      nodeType === NodeType.UNKNOWN
    );
  }
  if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)) {
    return (
      !nodeType ||
      nodeType === NodeType.METHOD ||
      nodeType === NodeType.FUNCTION ||
      nodeType === NodeType.UNKNOWN
    );
  }
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    return !nodeType || nodeType === NodeType.CLASS || nodeType === NodeType.UNKNOWN;
  }
  if (ts.isInterfaceDeclaration(node)) {
    return !nodeType || nodeType === NodeType.INTERFACE || nodeType === NodeType.UNKNOWN;
  }
  if (ts.isVariableDeclaration(node)) {
    return (
      !nodeType ||
      nodeType === NodeType.FUNCTION ||
      nodeType === NodeType.VARIABLE ||
      nodeType === NodeType.CONSTANT ||
      nodeType === NodeType.UNKNOWN
    );
  }
  if (ts.isEnumDeclaration(node)) {
    return !nodeType || nodeType === NodeType.ENUM || nodeType === NodeType.UNKNOWN;
  }
  return false;
}

function enclosingDeclaration(node: ts.Node): ts.Node {
  if (
    ts.isVariableDeclaration(node) &&
    node.parent &&
    ts.isVariableDeclarationList(node.parent) &&
    node.parent.parent &&
    ts.isVariableStatement(node.parent.parent)
  ) {
    return node.parent.parent;
  }
  if (
    (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
    node.parent &&
    ts.isVariableDeclaration(node.parent)
  ) {
    return enclosingDeclaration(node.parent);
  }
  return node;
}

/**
 * Resolve full symbol body line range from JS/TS source using the TypeScript compiler API.
 * Returns null when the file is unsupported or no declaration matches — never invents bounds.
 */
export function resolveSymbolBody(
  input: ResolveSymbolBodyInput,
): SymbolBodyMatch | null {
  const ext = extname(input.filePath).toLowerCase();
  if (!JS_TS_EXTENSIONS.has(ext)) {
    return null;
  }

  const kind =
    ext === '.ts' || ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.jsx'
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;

  const sf = ts.createSourceFile(
    input.filePath,
    input.content,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );

  const wantedName = normalizeSymbolName(input.symbolName);
  const wantedStart = input.startLine;
  const candidates: Array<{ node: ts.Node; startLine: number; endLine: number; name?: string }> =
    [];

  const visit = (node: ts.Node) => {
    if (isLikelyDeclaration(node, input.nodeType)) {
      const target = enclosingDeclaration(node);
      const startLine = lineOfPos(sf, target.getStart(sf, false));
      const endLine = lineOfPos(sf, target.getEnd());
      if (startLine === wantedStart || startLine === wantedStart - 1 || startLine === wantedStart + 1) {
        candidates.push({
          node: target,
          startLine,
          endLine,
          name: nodeName(node) ?? nodeName(target),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (candidates.length === 0) {
    return null;
  }

  let best = candidates[0]!;
  if (wantedName) {
    const named = candidates.find((c) => c.name === wantedName);
    if (named) {
      best = named;
    } else {
      // Prefer exact start line match among candidates.
      const exact = candidates.find((c) => c.startLine === wantedStart);
      if (exact) best = exact;
    }
  } else {
    const exact = candidates.find((c) => c.startLine === wantedStart);
    if (exact) best = exact;
  }

  // Prefer the largest span among equally good name/start matches (full declaration).
  for (const c of candidates) {
    const nameOk = !wantedName || c.name === wantedName || !c.name;
    const startOk = Math.abs(c.startLine - wantedStart) <= Math.abs(best.startLine - wantedStart);
    if (nameOk && startOk && c.endLine - c.startLine > best.endLine - best.startLine) {
      best = c;
    }
  }

  if (best.endLine < best.startLine) {
    return null;
  }

  return { startLine: best.startLine, endLine: best.endLine };
}

export function isJsOrTsPath(filePath: string): boolean {
  return JS_TS_EXTENSIONS.has(extname(filePath).toLowerCase());
}
