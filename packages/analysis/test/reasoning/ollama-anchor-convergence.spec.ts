import { describe, expect, it } from 'vitest';

import { formatSemanticFactsChecklist } from '../../src/reasoning/specialists/code-specialist.js';
import {
  branchConditionCovered,
  countStructuralAnchors,
  DeterministicSemanticReviewer,
  listUncoveredSemanticAnchors,
} from '../../src/reasoning/specialists/hypothesis-quality.js';
import type { SemanticFacts } from '../../src/tools/semantic-facts-extractor.js';

/**
 * P0 residual — Spanish paraphrases that a small Ollama model emits must
 * soft-anchor to SemanticFacts. Literal AST substrings are NOT required.
 */

const compileTrustFacts: SemanticFacts = {
  symbolId: 'compileTrust',
  sourceRange: { filePath: 'lib/utils.js', startLine: 8, endLine: 27 },
  parameters: [{ name: 'val' }],
  branches: [
    {
      kind: 'if',
      conditionText: "typeof val === 'function'",
      startLine: 9,
      endLine: 9,
    },
    {
      kind: 'if',
      conditionText: 'val === true',
      startLine: 11,
      endLine: 14,
    },
    {
      kind: 'if',
      conditionText: "typeof val === 'number'",
      startLine: 16,
      endLine: 19,
    },
    {
      kind: 'if',
      conditionText: "typeof val === 'string'",
      startLine: 21,
      endLine: 25,
    },
  ],
  returns: [
    { kind: 'identifier', text: 'val', startLine: 9, endLine: 9 },
    {
      kind: 'function',
      text: 'function(){ return true }',
      startLine: 13,
      endLine: 13,
    },
    {
      kind: 'function',
      text: 'function(a, i){ return i < val }',
      startLine: 18,
      endLine: 18,
    },
    {
      kind: 'external_call',
      text: 'proxyaddr.compile(val || [])',
      callee: 'proxyaddr.compile',
      startLine: 27,
      endLine: 27,
    },
  ],
  calls: [
    {
      callee: 'val.split',
      argumentTexts: ["','"],
      startLine: 23,
      endLine: 23,
    },
    {
      callee: 'proxyaddr.compile',
      argumentTexts: ['val || []'],
      startLine: 27,
      endLine: 27,
    },
  ],
  transformations: [
    {
      target: 'val',
      expressionText: "val.split(',').map(function (v) { return v.trim() })",
      startLine: 23,
      endLine: 25,
    },
  ],
  limitations: [
    'Return delegates to external call proxyaddr.compile; local AST does not prove the callee return type.',
  ],
};

/** Correct Spanish paraphrase — no literal `typeof val === 'function'` / `val === true`. */
const SPANISH_BEHAVIOR =
  'Si val es una función la reutiliza; si es true retorna un proxy que da true; ' +
  'si es número construye un evaluador i < val; si es cadena separa por comas y aplica trim; ' +
  'en otro caso delega en proxyaddr.compile con incertidumbre del contrato externo.';

const SPANISH_RESPONSIBILITY =
  'Normaliza entradas de confianza heterogéneas (función, true, número o cadena) ' +
  'hacia un evaluador, delegando en proxyaddr.compile cuando corresponde.';

const WEAK_NO_ANCHOR =
  'La función procesa la entrada de confianza y produce un resultado adecuado según el caso.';

describe('ollama semantic anchor convergence', () => {
  const reviewer = new DeterministicSemanticReviewer();

  it('accepts Spanish paraphrase behavior without literal AST substrings', () => {
    expect(SPANISH_BEHAVIOR.includes("typeof val === 'function'")).toBe(false);
    expect(SPANISH_BEHAVIOR.includes('val === true')).toBe(false);

    const anchors = countStructuralAnchors(
      SPANISH_BEHAVIOR.toLowerCase(),
      compileTrustFacts,
    );
    // Multi-branch (≥4) requires ≥4 anchors + external/transform coverage.
    expect(anchors).toBeGreaterThanOrEqual(4);

    const decision = reviewer.review({
      text: SPANISH_BEHAVIOR,
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('Accepted');
  });

  it('soft-matches branch paraphrases without typeof/exact equality or easy callees', () => {
    // Avoid literal AST, callees, and bare param name so only soft branch
    // overlap (función / true) can register anchors.
    const softOnly =
      'Si la entrada es una función la reutiliza; si es true retorna un proxy que da true.';
    expect(softOnly.toLowerCase().includes('typeof')).toBe(false);
    expect(softOnly.includes('val === true')).toBe(false);
    expect(softOnly.toLowerCase().includes('proxyaddr')).toBe(false);
    expect(/\bval\b/i.test(softOnly)).toBe(false);

    const anchors = countStructuralAnchors(
      softOnly.toLowerCase(),
      compileTrustFacts,
    );
    expect(anchors).toBeGreaterThanOrEqual(1);

    // Soft-only lacks string/proxyaddr coverage on a 4-branch symbol → revise.
    const decision = reviewer.review({
      text: softOnly,
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('RevisionRequested');
    expect(decision.reason).toMatch(/Anclas a citar:/i);
  });

  it('accepts Spanish paraphrase responsibility with soft anchors', () => {
    const decision = reviewer.review({
      text: SPANISH_RESPONSIBILITY,
      field: 'responsibility',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('Accepted');
  });

  it('lists concrete uncovered anchors in RevisionRequested reason', () => {
    const decision = reviewer.review({
      text: WEAK_NO_ANCHOR,
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('RevisionRequested');
    expect(decision.reason).toMatch(/Anclas a citar:/i);
    expect(decision.reason).toMatch(/rama:|proxyaddr|retorno:/i);
  });

  it('builds a compact AST checklist for the code specialist prompt', () => {
    const checklist = formatSemanticFactsChecklist(compileTrustFacts);
    expect(checklist).toMatch(/Checklist de anclas AST/i);
    expect(checklist).toMatch(/typeof val === 'function'/);
    expect(checklist).toMatch(/proxyaddr\.compile/);
    expect(checklist).toMatch(/Parámetros:\s*val/);
  });

  it('covers soft branchConditionCovered predicates for number/string/false', () => {
    expect(
      branchConditionCovered(
        "typeof val === 'number' y retorna hop",
        "typeof val === 'number'",
      ),
    ).toBe(true);
    expect(
      branchConditionCovered('si es un número construye hop', "typeof val === 'number'"),
    ).toBe(true);
    expect(
      branchConditionCovered('si es una cadena aplica trim', "typeof val === 'string'"),
    ).toBe(true);
    expect(
      branchConditionCovered('cuando es false retorna proxy', 'val === false'),
    ).toBe(true);
    expect(
      branchConditionCovered('la función procesa la entrada', "typeof val === 'function'"),
    ).toBe(false);
  });

  it('lists uncovered anchors for weak text', () => {
    const missing = listUncoveredSemanticAnchors([WEAK_NO_ANCHOR], compileTrustFacts);
    expect(missing.some((m) => m.startsWith('rama:'))).toBe(true);
    expect(missing.some((m) => /proxyaddr/i.test(m))).toBe(true);
  });

  it('checklist handles empty facts without crashing', () => {
    const empty: SemanticFacts = {
      symbolId: 'x',
      sourceRange: { filePath: 'x.js', startLine: 1 },
      parameters: [],
      branches: [],
      returns: [],
      calls: [],
      transformations: [],
      limitations: [],
    };
    expect(formatSemanticFactsChecklist(empty)).toMatch(/Checklist de anclas AST/i);
  });

  it('still rejects input/return confusion and invented types', () => {
    const swap = reviewer.review({
      text: 'El retorno es un string porque el parámetro val es string y Number(val) tipa el resultado.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(swap.status).toBe('RevisionRequested');

    const invented = reviewer.review({
      text: 'Devuelve un TipoExternoInventado cuando val no es función ni booleano.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(invented.status).toBe('RevisionRequested');

    const generic = reviewer.review({
      text: 'Hace algo con la entrada.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(generic.status).toBe('RevisionRequested');
  });

  it('rejects multi-branch behavior missing split/trim even with other anchors', () => {
    const incomplete =
      'Si val es una función retorna val; si es true retorna una función true; ' +
      'si es número usa i < val; si es cadena no detalla; delega en proxyaddr.compile con incertidumbre.';
    const decision = reviewer.review({
      text: incomplete,
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('RevisionRequested');
    expect(decision.reason).toMatch(/Obligatorias aún:.*split\/coma \+ trim/i);
  });

  it('accepts limpia as Spanish soft-match for trim transforms', () => {
    const withLimpia =
      'Si val es una función la reutiliza; si es true retorna un proxy true; ' +
      'si es número evalúa i < val; si es cadena separa por comas y limpia cada valor; ' +
      'delega en proxyaddr.compile con incertidumbre del contrato externo.';
    const decision = reviewer.review({
      text: withLimpia,
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('Accepted');
  });
});
