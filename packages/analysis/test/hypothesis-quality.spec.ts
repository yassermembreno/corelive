import { describe, expect, it } from 'vitest';

import {
  contradictsPeers,
  DeterministicSemanticReviewer,
  isExcerptEcho,
  isTrivialHypothesisText,
} from '../src/reasoning/specialists/hypothesis-quality.js';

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