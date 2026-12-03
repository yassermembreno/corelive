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

export type SourceRange = {
  filePath: string;
  startLine?: number;
  endLine?: number;
};

export type ParameterFact = {
  name: string;
  optional?: boolean;
  /** Surface type text when present; never inferred from usage. */
  typeText?: string;
};

export type BranchFact = {
  kind: 'if' | 'else' | 'switch' | 'case' | 'ternary';
  conditionText?: string;
  startLine: number;
  endLine: number;
};

export type ReturnFact = {
  kind: 'literal' | 'identifier' | 'function' | 'call' | 'external_call' | 'other';
  text: string;
  callee?: string;
  startLine: number;
  endLine: number;
};

export type CallFact = {
  callee: string;
  argumentTexts: string[];
  startLine: number;
  endLine: number;
};

export type TransformationFact = {
  target: string;
  expressionText: string;
  startLine: number;
  endLine: number;
};

export type SemanticFacts = {
  symbolId: string;
  sourceRange: SourceRange;
  parameters: ParameterFact[];
  branches: BranchFact[];
  returns: ReturnFact[];
  calls: CallFact[];
  transformations: TransformationFact[];
  limitations: string[];
};

export type ExtractSemanticFactsInput = {
  symbolId: string;
  filePath: string;
  content: string;
  startLine: number;
  endLine?: number;
  symbolName?: string;
  nodeType?: NodeType | string;
};

function normalizeSymbolName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  let n = name.trim();
  if (n.endsWith('()')) n = n.slice(0, -2);
  if (n.startsWith('.')) n = n.slice(1);
  return n || undefined;
}

function lineOfPos(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function textOf(sf: ts.SourceFile, node: ts.Node): string {
  return node.getText(sf).replace(/\s+/g, ' ').trim();
}

function calleeText(sf: ts.SourceFile, expr: ts.Expression): string {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    return textOf(sf, expr);
  }
  if (ts.isElementAccessExpression(expr)) {
    return textOf(sf, expr);
  }
  return textOf(sf, expr);
}

function isLikelyDeclaration(node: ts.Node, nodeType?: NodeType | string): boolean {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node)
  ) {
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
  if (ts.isVariableDeclaration(node)) {
    return (
      !nodeType ||
      nodeType === NodeType.FUNCTION ||
      nodeType === NodeType.VARIABLE ||
      nodeType === NodeType.CONSTANT ||
      nodeType === NodeType.UNKNOWN
    );
  }
  return false;
}

function nodeName(node: ts.Node): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isMethodSignature(node)
  ) {
    return node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  return undefined;
}

/** Name from `exports.foo = function` / `obj.foo = function` / `foo = function`. */
function assignedFunctionName(
  node: ts.Node,
  sf: ts.SourceFile,
): string | undefined {
  let current: ts.Node | undefined = node;
  if (
    (ts.isFunctionExpression(current) || ts.isArrowFunction(current)) &&
    current.parent
  ) {
    current = current.parent;
  }
  if (
    current &&
    ts.isBinaryExpression(current) &&
    current.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const left = current.left;
    if (ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.name)) {
      return left.name.text;
    }
    if (ts.isIdentifier(left)) {
      return left.text;
    }
    return textOf(sf, left).split('.').pop();
  }
  return undefined;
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

function functionLikeFrom(node: ts.Node): ts.SignatureDeclaration | null {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  ) {
    return node;
  }
  if (ts.isVariableStatement(node)) {
    for (const decl of node.declarationList.declarations) {
      if (
        decl.initializer &&
        (ts.isFunctionExpression(decl.initializer) ||
          ts.isArrowFunction(decl.initializer))
      ) {
        return decl.initializer;
      }
    }
  }
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    (ts.isFunctionExpression(node.initializer) ||
      ts.isArrowFunction(node.initializer))
  ) {
    return node.initializer;
  }
  return null;
}

function classifyReturn(
  sf: ts.SourceFile,
  expr: ts.Expression | undefined,
): Omit<ReturnFact, 'startLine' | 'endLine'> {
  if (!expr) {
    return { kind: 'other', text: 'undefined' };
  }
  if (
    ts.isStringLiteral(expr) ||
    ts.isNumericLiteral(expr) ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  ) {
    return { kind: 'literal', text: textOf(sf, expr) };
  }
  if (ts.isIdentifier(expr)) {
    return { kind: 'identifier', text: expr.text };
  }
  if (
    ts.isFunctionExpression(expr) ||
    ts.isArrowFunction(expr) ||
    ts.isClassExpression(expr)
  ) {
    return { kind: 'function', text: textOf(sf, expr).slice(0, 120) };
  }
  if (ts.isCallExpression(expr)) {
    const callee = calleeText(sf, expr.expression);
    const knownLocal = false;
    return {
      kind: knownLocal ? 'call' : 'external_call',
      text: textOf(sf, expr),
      callee,
    };
  }
  return { kind: 'other', text: textOf(sf, expr).slice(0, 160) };
}

function findBestDeclaration(
  sf: ts.SourceFile,
  input: ExtractSemanticFactsInput,
): ts.Node | null {
  const wantedName = normalizeSymbolName(input.symbolName);
  const wantedStart = input.startLine;
  const candidates: Array<{
    node: ts.Node;
    startLine: number;
    endLine: number;
    name?: string;
  }> = [];

  const visit = (node: ts.Node) => {
    if (isLikelyDeclaration(node, input.nodeType)) {
      const target = enclosingDeclaration(node);
      const startLine = lineOfPos(sf, target.getStart(sf, false));
      const endLine = lineOfPos(sf, target.getEnd());
      // Keep the first pass tight (±1). A broad endLine window falsely matches
      // excerpt-local line 1 when wantedStart is an absolute file line.
      if (
        startLine === wantedStart ||
        startLine === wantedStart - 1 ||
        startLine === wantedStart + 1
      ) {
        candidates.push({
          node: target,
          startLine,
          endLine,
          name:
            nodeName(node) ??
            nodeName(target) ??
            assignedFunctionName(target, sf),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // When content is an already-sliced excerpt, AST line numbers are relative to
  // the excerpt (line 1 = first excerpt line) while wantedStart is absolute.
  // A first-pass ±1 hit can falsely bind a nested function (e.g. local L6 ≈
  // absolute startLine 7). If the requested name was not found, remap.
  const hasNamed =
    wantedName != null && candidates.some((c) => c.name === wantedName);
  if (candidates.length === 0 || (wantedName != null && !hasNamed)) {
    const offsetHits: typeof candidates = [];
    const visitOffset = (node: ts.Node) => {
      if (isLikelyDeclaration(node, input.nodeType)) {
        const target = enclosingDeclaration(node);
        const localStart = lineOfPos(sf, target.getStart(sf, false));
        const localEnd = lineOfPos(sf, target.getEnd());
        const absStart = localStart + wantedStart - 1;
        const absEnd = localEnd + wantedStart - 1;
        if (
          absStart === wantedStart ||
          absStart === wantedStart - 1 ||
          absStart === wantedStart + 1
        ) {
          const name =
            nodeName(node) ??
            nodeName(target) ??
            assignedFunctionName(target, sf);
          offsetHits.push({
            node: target,
            startLine: absStart,
            endLine: absEnd,
            name,
          });
        }
      }
      ts.forEachChild(node, visitOffset);
    };
    visitOffset(sf);
    if (wantedName) {
      const namedOffsets = offsetHits.filter((c) => c.name === wantedName);
      candidates.length = 0;
      candidates.push(...namedOffsets);
    } else if (candidates.length === 0) {
      candidates.push(...offsetHits);
    }
  }

  if (candidates.length === 0) return null;

  // Prefer an exact name match when requested — never replace it with a longer
  // anonymous nested function that happens to sit closer on the line axis.
  if (wantedName) {
    const named = candidates.filter((c) => c.name === wantedName);
    if (named.length > 0) {
      named.sort(
        (a, b) =>
          Math.abs(a.startLine - wantedStart) -
            Math.abs(b.startLine - wantedStart) ||
          b.endLine - b.startLine - (a.endLine - a.startLine),
      );
      return named[0]!.node;
    }
  }

  let best = candidates[0]!;
  const exact = candidates.find((c) => c.startLine === wantedStart);
  if (exact) {
    best = exact;
  }
  for (const c of candidates) {
    const startOk =
      Math.abs(c.startLine - wantedStart) <=
      Math.abs(best.startLine - wantedStart);
    if (startOk && c.endLine - c.startLine > best.endLine - best.startLine) {
      best = c;
    }
  }
  return best.node;
}

/**
 * Deterministic semantic facts from JS/TS AST. Does not invent return types
 * from parameter types. External calls are recorded with limitations.
 */
export function extractSemanticFacts(
  input: ExtractSemanticFactsInput,
): SemanticFacts | null {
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

  const decl = findBestDeclaration(sf, input);
  if (!decl) {
    return {
      symbolId: input.symbolId,
      sourceRange: {
        filePath: input.filePath,
        startLine: input.startLine,
        endLine: input.endLine,
      },
      parameters: [],
      branches: [],
      returns: [],
      calls: [],
      transformations: [],
      limitations: [
        'AST declaration for the symbol was not located; semantic facts are empty.',
      ],
    };
  }

  // When content is an already-sliced excerpt, AST lines are relative to the
  // excerpt (local line 1) while input.startLine is the absolute file line.
  // Remap every emitted coordinate to absolute file lines.
  const localDeclStart = lineOfPos(sf, decl.getStart(sf, false));
  const lineOffset = input.startLine - localDeclStart;
  const absLine = (local: number): number => local + lineOffset;

  const fn = functionLikeFrom(decl);
  const parameters: ParameterFact[] = [];
  const branches: BranchFact[] = [];
  const returns: ReturnFact[] = [];
  const calls: CallFact[] = [];
  const transformations: TransformationFact[] = [];
  const limitations: string[] = [];

  // Unbalanced braces usually mean the verified fragment was truncated.
  const openBraces = (input.content.match(/\{/g) ?? []).length;
  const closeBraces = (input.content.match(/\}/g) ?? []).length;
  if (openBraces > closeBraces) {
    limitations.push(
      'Source fragment appears truncated; semantic facts may be incomplete.',
    );
  }

  if (fn) {
    for (const p of fn.parameters) {
      if (ts.isParameter(p) && ts.isIdentifier(p.name)) {
        parameters.push({
          name: p.name.text,
          optional: Boolean(p.questionToken || p.initializer),
          typeText: p.type ? textOf(sf, p.type) : undefined,
        });
      } else if (ts.isParameter(p)) {
        parameters.push({
          name: textOf(sf, p.name),
          optional: Boolean(p.questionToken || p.initializer),
        });
      }
    }
  } else {
    limitations.push(
      'Symbol is not a function-like declaration; parameters were not extracted.',
    );
  }

  const root = fn ?? decl;

  const isFunctionScopeBoundary = (node: ts.Node): boolean =>
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isClassExpression(node) ||
    ts.isClassDeclaration(node);

  const walk = (node: ts.Node) => {
    // Nested function / class scopes belong to other symbols — do not
    // attribute their returns/calls/transforms to the outer target.
    if (node !== root && isFunctionScopeBoundary(node)) {
      return;
    }

    if (ts.isIfStatement(node)) {
      branches.push({
        kind: 'if',
        conditionText: textOf(sf, node.expression),
        startLine: absLine(lineOfPos(sf, node.getStart(sf))),
        endLine: absLine(lineOfPos(sf, node.getEnd())),
      });
      if (node.elseStatement) {
        branches.push({
          kind: 'else',
          startLine: absLine(lineOfPos(sf, node.elseStatement.getStart(sf))),
          endLine: absLine(lineOfPos(sf, node.elseStatement.getEnd())),
        });
      }
    } else if (ts.isConditionalExpression(node)) {
      branches.push({
        kind: 'ternary',
        conditionText: textOf(sf, node.condition),
        startLine: absLine(lineOfPos(sf, node.getStart(sf))),
        endLine: absLine(lineOfPos(sf, node.getEnd())),
      });
    } else if (ts.isSwitchStatement(node)) {
      branches.push({
        kind: 'switch',
        conditionText: textOf(sf, node.expression),
        startLine: absLine(lineOfPos(sf, node.getStart(sf))),
        endLine: absLine(lineOfPos(sf, node.getEnd())),
      });
    } else if (ts.isCaseClause(node)) {
      branches.push({
        kind: 'case',
        conditionText: textOf(sf, node.expression),
        startLine: absLine(lineOfPos(sf, node.getStart(sf))),
        endLine: absLine(lineOfPos(sf, node.getEnd())),
      });
    }

    if (ts.isReturnStatement(node)) {
      const classified = classifyReturn(sf, node.expression ?? undefined);
      returns.push({
        ...classified,
        startLine: absLine(lineOfPos(sf, node.getStart(sf))),
        endLine: absLine(lineOfPos(sf, node.getEnd())),
      });
      if (classified.kind === 'external_call') {
        limitations.push(
          `Return delegates to external call ${classified.callee ?? '(unknown)'}; local AST does not prove the callee return type.`,
        );
      }
    }

    if (ts.isCallExpression(node)) {
      calls.push({
        callee: calleeText(sf, node.expression),
        argumentTexts: node.arguments.map((a) => textOf(sf, a)),
        startLine: absLine(lineOfPos(sf, node.getStart(sf))),
        endLine: absLine(lineOfPos(sf, node.getEnd())),
      });
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (ts.isIdentifier(node.left)) {
        transformations.push({
          target: node.left.text,
          expressionText: textOf(sf, node.right),
          startLine: absLine(lineOfPos(sf, node.getStart(sf))),
          endLine: absLine(lineOfPos(sf, node.getEnd())),
        });
      }
    }

    ts.forEachChild(node, walk);
  };
  walk(root);

  // Arrow concise body: `() => expr` is an implicit return.
  if (fn && ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
    const classified = classifyReturn(sf, fn.body);
    returns.push({
      ...classified,
      startLine: absLine(lineOfPos(sf, fn.body.getStart(sf))),
      endLine: absLine(lineOfPos(sf, fn.body.getEnd())),
    });
    if (classified.kind === 'external_call') {
      limitations.push(
        `Return delegates to external call ${classified.callee ?? '(unknown)'}; local AST does not prove the callee return type.`,
      );
    }
  }

  const startLine = absLine(lineOfPos(sf, decl.getStart(sf, false)));
  const endLine = absLine(lineOfPos(sf, decl.getEnd()));

  if (input.endLine != null && endLine > input.endLine) {
    limitations.push(
      'Symbol body extends beyond the verified fragment; semantic facts may be incomplete.',
    );
  }

  return {
    symbolId: input.symbolId,
    sourceRange: {
      filePath: input.filePath,
      startLine,
      endLine,
    },
    parameters,
    branches,
    returns,
    calls,
    transformations,
    limitations: [...new Set(limitations)],
  };
}
