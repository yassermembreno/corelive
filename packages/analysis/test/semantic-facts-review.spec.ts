import { describe, expect, it } from 'vitest';

import {
  DeterministicSemanticReviewer,
  reviewAgainstSemanticFacts,
} from '../src/reasoning/specialists/hypothesis-quality.js';
import type { SemanticFacts } from '../src/tools/semantic-facts-extractor.js';

const compileTrustFacts: SemanticFacts = {
  symbolId: 'compileTrust',
  sourceRange: { filePath: 'lib/utils.js', startLine: 1, endLine: 40 },
  parameters: [{ name: 'val' }],
  branches: [
    { kind: 'if', conditionText: "typeof val === 'function'", startLine: 2, endLine: 3 },
    { kind: 'if', conditionText: 'val === true', startLine: 5, endLine: 8 },
    { kind: 'if', conditionText: "typeof val === 'string'", startLine: 15, endLine: 17 },
  ],
  returns: [
    { kind: 'identifier', text: 'val', startLine: 3, endLine: 3 },
    { kind: 'function', text: 'function proxytrust(){ return true }', startLine: 6, endLine: 6 },
    {
      kind: 'external_call',
      text: "proxyaddr.compile(val || '*')",
      callee: 'proxyaddr.compile',
      startLine: 16,
      endLine: 16,
    },
  ],
  calls: [
    {
      callee: 'proxyaddr.compile',
      argumentTexts: ["val || '*'"],
      startLine: 16,
      endLine: 16,
    },
  ],
  transformations: [],
  limitations: [
    'Return delegates to external call proxyaddr.compile; local AST does not prove the callee return type.',
  ],
};

describe('semantic facts hypothesis review', () => {
  it('rejects confusing parameter typeof with return type', () => {
    const decision = reviewAgainstSemanticFacts(
      'compileTrust retorna una función porque val es function',
      compileTrustFacts,
      'behavior',
    );
    expect(decision?.status).toBe('RevisionRequested');
    expect(decision?.reason).toMatch(/entrada|retorno|parámetro|external/i);
  });

  it('rejects strong return typing for external_call without uncertainty', () => {
    const decision = reviewAgainstSemanticFacts(
      'Siempre retorna una función compilada de confianza',
      compileTrustFacts,
      'behavior',
    );
    expect(decision?.status).toBe('RevisionRequested');
  });

  it('rejects absolutes incompatible with multiple branches', () => {
    const decision = reviewAgainstSemanticFacts(
      'El comportamiento siempre debe ser el mismo sin importar la entrada recibida en el sistema',
      compileTrustFacts,
      'behavior',
    );
    expect(decision?.status).toBe('RevisionRequested');
    expect(decision?.reason).toMatch(/ramas/i);
  });

  it('accepts careful wording with external dependency', () => {
    const reviewer = new DeterministicSemanticReviewer();
    const decision = reviewer.review({
      text: 'Si val es string, el retorno depende de proxyaddr.compile; incertidumbre sobre el contrato externo. Si val es function, retorna val.',
      field: 'behavior',
      excerpt: null,
      peerTexts: [],
      semanticFacts: compileTrustFacts,
    });
    expect(decision.status).toBe('Accepted');
  });
});
