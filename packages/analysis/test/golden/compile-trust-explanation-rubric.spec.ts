import { describe, expect, it } from 'vitest';

import {
  evaluateCompileTrustExplanation,
  noneMatch,
  COMPILE_TRUST_MUST_NEVER,
} from './explanation-rubric.js';

describe('compileTrust explanation rubric', () => {
  it('rejects global return-type mashups and import-as-call claims', () => {
    const bad = [
      'compileTrust devuelve un booleano, número o cadena según la entrada',
      'application.js llama directamente a compileTrust()',
      'El valor debe ser una función',
    ];
    const never = noneMatch(bad, COMPILE_TRUST_MUST_NEVER);
    expect(never.ok).toBe(false);

    const evalBad = evaluateCompileTrustExplanation(bad);
    expect(evalBad.pass).toBe(false);
    expect(evalBad.failures.length).toBeGreaterThan(0);
  });

  it('accepts branch-aware wording with proxyaddr uncertainty', () => {
    const good = [
      'Si typeof val === \'function\', retorna val. Si val === true, retorna una función que siempre es true.',
      'Para strings, normaliza comas y delega en proxyaddr.compile; incertidumbre sobre el contrato externo. Los importadores (application.js) no son callers CALLS.',
    ];
    const result = evaluateCompileTrustExplanation(good);
    expect(result.pass).toBe(true);
  });

  it('rejects trivial generics', () => {
    const result = evaluateCompileTrustExplanation(['returns a function']);
    expect(result.pass).toBe(false);
  });
});
