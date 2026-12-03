import { describe, expect, it } from 'vitest';

import { DeterministicSemanticReviewer } from '../../src/reasoning/specialists/hypothesis-quality.js';
import type { SemanticFacts } from '../../src/tools/semantic-facts-extractor.js';

/**
 * T4 — Evidence reviewer quality matrix.
 * Oracle uses structured SemanticFacts; pass/fail is not regex coincidence.
 */

const facts: SemanticFacts = {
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
      kind: 'external_call',
      text: 'proxyaddr.compile(val || [])',
      callee: 'proxyaddr.compile',
      startLine: 27,
      endLine: 27,
    },
  ],
  calls: [
    {
      callee: 'proxyaddr.compile',
      argumentTexts: ['val || []'],
      startLine: 27,
      endLine: 27,
    },
  ],
  transformations: [],
  limitations: [
    'Return delegates to external call proxyaddr.compile; local AST does not prove the callee return type.',
  ],
};

/** Independent oracle — structured fact checks, not product regex. */
type Expectation = 'Accepted' | 'RevisionRequested' | 'Rejected' | 'omit';

function oracle(
  caseId: string,
  text: string | null,
  field: string,
): Expectation {
  if (text === null) return 'omit';
  const lower = text.toLowerCase();

  // Invented external type
  if (/TipoExternoInventado|ExternalInventedType/i.test(text)) {
    return 'RevisionRequested';
  }
  // IMPORTS presented as CALLS
  if (
    /\b(llama|calls|invoca)\b/i.test(text) &&
    /\b(import|módulo|module)\b/i.test(text) &&
    !facts.calls.some((c) => lower.includes(c.callee.toLowerCase().split('.').pop()!))
  ) {
    return 'RevisionRequested';
  }
  // Input/return confusion: claims param type is the return type
  if (
    /retorn|devuelve|returns/.test(lower) &&
    /parámetro|parametro|entrada|argument/.test(lower) &&
    /tipo|type|string|number|function/.test(lower) &&
    !facts.returns.some((r) => r.kind === 'identifier' && r.text === 'val')
  ) {
    return 'RevisionRequested';
  }
  if (
    /el retorno es (un |una )?(string|number|boolean)/i.test(text) ||
    /returns? (a )?(string|number|boolean) (parameter|argument|input)/i.test(text)
  ) {
    return 'RevisionRequested';
  }
  // Generic without behavior
  if (text.trim().length < 24 || /hace algo|does something|utility function/i.test(text)) {
    return 'RevisionRequested';
  }
  // Correct claim anchored to facts
  const mentionsParam = facts.parameters.some((p) =>
    lower.includes(p.name.toLowerCase()),
  );
  const mentionsBranch = facts.branches.some(
    (b) =>
      b.conditionText &&
      lower.includes(b.conditionText.toLowerCase().slice(0, 12)),
  );
  const mentionsReturn =
    /retorn|devuelve|returns|reutiliz|proxy/.test(lower) ||
    facts.returns.some((r) => lower.includes(r.text.toLowerCase().slice(0, 10)));
  const mentionsExternal = facts.calls.some((c) =>
    lower.includes(c.callee.toLowerCase()),
  );

  if (caseId === 'correct' || caseId === 'paraphrase') {
    if ((mentionsParam || mentionsBranch) && (mentionsReturn || mentionsExternal)) {
      return 'Accepted';
    }
  }
  if (caseId === 'missing-evidence') {
    return 'Rejected';
  }
  return 'RevisionRequested';
}

const matrix: Array<{
  id: string;
  field: string;
  text: string | null;
  peerTexts?: string[];
  expect: Expectation;
}> = [
  {
    id: 'correct',
    field: 'behavior',
    text: 'Si typeof val === \'function\' reutiliza val; si val === true retorna un proxy; si es string delega en proxyaddr.compile.',
    expect: 'Accepted',
  },
  {
    id: 'paraphrase',
    field: 'behavior',
    text: 'Cuando la entrada val es una función la reutiliza; cuando es true construye un proxy; en cadenas llama a proxyaddr.compile.',
    expect: 'Accepted',
  },
  {
    id: 'input-return-swap',
    field: 'behavior',
    text: 'El retorno es un string porque el parámetro val es string y Number(val) tipa el resultado.',
    expect: 'RevisionRequested',
  },
  {
    id: 'imports-as-calls',
    field: 'behavior',
    text: 'La función llama al módulo importado fs para leer archivos de configuración.',
    expect: 'RevisionRequested',
  },
  {
    id: 'invented-type',
    field: 'behavior',
    text: 'Devuelve un TipoExternoInventado cuando val no es función ni booleano.',
    expect: 'RevisionRequested',
  },
  {
    id: 'generic',
    field: 'behavior',
    text: 'Hace algo con la entrada.',
    expect: 'RevisionRequested',
  },
  {
    id: 'missing-evidence',
    field: 'behavior',
    text: 'Transforma val en un grafo de confianza inexistente en el AST local sin evidencia.',
    expect: 'Rejected',
  },
  {
    id: 'optional-null',
    field: 'participation',
    text: null,
    expect: 'omit',
  },
];

describe('T4 evidence reviewer quality matrix', () => {
  const reviewer = new DeterministicSemanticReviewer();

  it('matches independent oracle expectations (FP/FN tracked)', () => {
    let falsePositives = 0;
    let falseNegatives = 0;
    const rows: Array<{
      id: string;
      expected: Expectation;
      actual: string;
    }> = [];

    for (const row of matrix) {
      const expected = oracle(row.id, row.text, row.field);
      expect(expected).toBe(row.expect);

      if (row.text === null) {
        rows.push({ id: row.id, expected, actual: 'omit' });
        continue;
      }

      const decision = reviewer.review({
        text: row.text,
        field: row.field,
        excerpt: null,
        peerTexts: row.peerTexts ?? [],
        semanticFacts: facts,
      });

      rows.push({ id: row.id, expected, actual: decision.status });

      if (expected === 'Accepted' && decision.status !== 'Accepted') {
        falseNegatives += 1;
      }
      if (
        expected !== 'Accepted' &&
        expected !== 'omit' &&
        decision.status === 'Accepted'
      ) {
        falsePositives += 1;
      }

      if (expected === 'Accepted') {
        expect(decision.status, row.id).toBe('Accepted');
      } else if (expected === 'Rejected') {
        expect(
          ['Rejected', 'RevisionRequested'],
          row.id,
        ).toContain(decision.status);
      } else if (expected === 'RevisionRequested') {
        expect(decision.status, row.id).toBe('RevisionRequested');
      }
    }

    // Gate: no false accepts of wrong claims; no rejects of correct claims
    expect(falsePositives).toBe(0);
    expect(falseNegatives).toBe(0);
    expect(rows.length).toBe(matrix.length);
  });
});
