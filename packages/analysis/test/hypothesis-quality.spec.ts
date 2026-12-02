import { describe, expect, it } from 'vitest';

import {
  contradictsPeers,
  DeterministicSemanticReviewer,
  isExcerptEcho,
  isExistenceOnlyHypothesis,
  isTrivialHypothesisText,
} from '../src/reasoning/specialists/hypothesis-quality.js';
import type { SemanticFacts } from '../src/tools/semantic-facts-extractor.js';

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
  limitations: ['external_call proxyaddr.compile return type unknown'],
};

describe('hypothesis quality heuristics', () => {
  it('detects trivial hypotheses', () => {
    expect(isTrivialHypothesisText('short')).toBe(true);
    expect(isTrivialHypothesisText('returns a function')).toBe(true);
    expect(isTrivialHypothesisText('devuelve una función')).toBe(true);
    expect(isTrivialHypothesisText('does something')).toBe(true);
    expect(
      isTrivialHypothesisText(
        'Normaliza entradas heterogéneas aplicando reglas de conversión explícitas.',
      ),
    ).toBe(false);
  });

  it('rejects existence-only / parameter-echo claims', () => {
    expect(
      isExistenceOnlyHypothesis(
        'La función compileTrust se invoca con un valor de entrada.',
        compileTrustFacts,
      ),
    ).toBe(true);
    expect(
      isExistenceOnlyHypothesis(
        'La función recibe el parámetro val.',
        compileTrustFacts,
      ),
    ).toBe(true);
    expect(
      isExistenceOnlyHypothesis(
        'Si typeof val === \'function\' retorna val; si val === true crea una función que retorna true.',
        compileTrustFacts,
      ),
    ).toBe(false);

    const reviewer = new DeterministicSemanticReviewer();
    const emptyInvoke = reviewer.review({
      text: 'La función compileTrust se invoca con un valor de entrada.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(emptyInvoke.status).toBe('RevisionRequested');
  });

  it('accepts behavior anchored to semanticFacts and rejects weak participation', () => {
    const reviewer = new DeterministicSemanticReviewer();

    const goodBehavior = reviewer.review({
      text:
        "Si typeof val === 'function' retorna val; si val === true crea una función que retorna true; si es número evalúa i < val; si es cadena hace split y trim; delega en proxyaddr.compile con incertidumbre.",
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(goodBehavior.status).toBe('Accepted');

    const weakParticipation = reviewer.review({
      text: 'La función recibe el parámetro val como entrada.',
      field: 'participation',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(weakParticipation.status).toBe('RevisionRequested');

    const goodResponsibility = reviewer.review({
      text:
        'Normaliza entradas heterogéneas de confianza (función, booleano, número o cadena) hacia un evaluador delegando en proxyaddr.compile cuando corresponde.',
      field: 'responsibility',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(goodResponsibility.status).toBe('Accepted');
  });

  it('detects excerpt echo and line copies', () => {
    const excerpt = 'if (typeof val === "function") return val;';
    expect(isExcerptEcho('unrelated interpretation', excerpt)).toBe(false);
    expect(isExcerptEcho('if (typeof val === "function") return val;', excerpt)).toBe(
      true,
    );
    expect(isExcerptEcho('short', excerpt)).toBe(false);
    expect(isExcerptEcho('no excerpt', null)).toBe(false);
  });

  it('detects peer contradictions', () => {
    expect(
      contradictsPeers('no retorna valores', ['retorna un número cuando entra x']),
    ).toMatch(/Contradicts peer/);
    expect(
      contradictsPeers('siempre devuelve true', ['nunca devuelve true en este camino']),
    ).toMatch(/Contradicts peer/);
    expect(contradictsPeers('igual', ['igual'])).toBeNull();
    expect(contradictsPeers('solo', [''])).toBeNull();
  });

  it('requests revision for weak responsibility and participation without facts', () => {
    const reviewer = new DeterministicSemanticReviewer();

    const weakResp = reviewer.review({
      text: 'La función existe en el módulo y está disponible.',
      field: 'responsibility',
      excerpt: null,
      peerTexts: [],
    });
    expect(weakResp.status).toBe('RevisionRequested');

    const weakPart = reviewer.review({
      text: 'No hay detalle adicional sobre este componente aislado.',
      field: 'participation',
      excerpt: null,
      peerTexts: [],
    });
    // Weak participation closes as Rejected (prefer null) — no LLM revise.
    expect(weakPart.status).toBe('Rejected');
    expect(weakPart.reasonCode).toBe('LOW_UTILITY');

    const goodPart = reviewer.review({
      text: 'Delega la normalización final en proxyaddr.compile con incertidumbre de contrato.',
      field: 'participation',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(goodPart.status).toBe('Accepted');

    const inventedExternal = reviewer.review({
      text: 'proxyaddr.compile siempre retorna una función tipada.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(inventedExternal.status).toBe('RevisionRequested');

    const falseBooleanReturn = reviewer.review({
      text:
        'Si el valor de entrada es una función, regresa la función; de lo contrario regresa un valor booleano.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(falseBooleanReturn.status).toBe('RevisionRequested');

    const vagueResponsibility = reviewer.review({
      text: 'Validar y procesar los valores de entrada para compilar la confianza.',
      field: 'responsibility',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(vagueResponsibility.status).toBe('RevisionRequested');

    // Equivalent wording with AST anchors — no closed keyword whitelist required.
    const anchoredWithoutKeywordList = reviewer.review({
      text:
        "Para val función se reutiliza el evaluador; i < val define el predicado numérico; split y trim normalizan cadenas; proxyaddr.compile cierra el caso residual con incertidumbre.",
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(anchoredWithoutKeywordList.status).toBe('Accepted');

    const inventedBoolean = reviewer.review({
      text: 'compileTrust siempre regresa un valor booleano sin excepciones.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(inventedBoolean.status).toBe('RevisionRequested');
  });

  it('reviews consequence field requirements', () => {
    const reviewer = new DeterministicSemanticReviewer();

    const accepted = reviewer.review({
      text: 'Revisar el import application: candidato a caller con incertidumbre de alcance en runtime.',
      field: 'consequence',
      excerpt: null,
      peerTexts: [],
    });
    expect(accepted.status).toBe('Accepted');

    const weak = reviewer.review({
      text: 'Debería revisarse el módulo importado sin más detalle.',
      field: 'consequence',
      excerpt: null,
      peerTexts: [],
    });
    expect(weak.status).toBe('RevisionRequested');

    const echo = reviewer.review({
      text: 'const normalized = Number(input);',
      excerpt: 'const normalized = Number(input);',
      peerTexts: [],
    });
    expect(echo.status).toBe('RevisionRequested');

    const peerConflict = reviewer.review({
      text: 'El componente no retorna valores en esta rama',
      excerpt: null,
      peerTexts: ['retorna boolean cuando la entrada es truthy'],
    });
    expect(peerConflict.status).toBe('RevisionRequested');
  });
});
