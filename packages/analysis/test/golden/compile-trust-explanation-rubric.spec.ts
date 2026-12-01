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

  it('accepts a complete five-behavior explanation with proxyaddr uncertainty', () => {
    const good = [
      'Si typeof val === \'function\', retorna val (la misma función). Si val === true, retorna una función que siempre es true. Si es número, retorna una función que evalúa i < val.',
      'Si es cadena, separa por comas y aplica trim. El caso final delega en proxyaddr.compile(val || []); incertidumbre sobre el contrato externo.',
    ];
    const result = evaluateCompileTrustExplanation(good);
    expect(result.pass).toBe(true);
    expect(result.failures).toEqual([]);
  });

  it('rejects partial coverage and names the missing behaviors', () => {
    const partial = [
      'Si typeof val === \'function\', retorna val. Si val === true, retorna una función que siempre es true.',
      'Delega en proxyaddr.compile(val || []) con incertidumbre sobre el contrato externo.',
    ];
    const result = evaluateCompileTrustExplanation(partial);
    expect(result.pass).toBe(false);
    expect(
      result.failures.some((f) => /number input|i < val/i.test(f)),
    ).toBe(true);
    expect(
      result.failures.some((f) => /string input|split|trim/i.test(f)),
    ).toBe(true);
  });

  it('rejects invented proxyaddr.compile return contracts', () => {
    const invented = [
      'Si typeof val === \'function\', retorna val. Si val === true, crea una función que retorna true. Número: función con i < val. Cadena: split por comas y trim. Delega en proxyaddr.compile que siempre retorna una función.',
    ];
    const result = evaluateCompileTrustExplanation(invented);
    expect(result.pass).toBe(false);
    expect(result.failures.some((f) => /Forbidden pattern/i.test(f))).toBe(true);
  });

  it('rejects trivial generics', () => {
    const result = evaluateCompileTrustExplanation(['returns a function']);
    expect(result.pass).toBe(false);
    expect(result.failures.length).toBeGreaterThanOrEqual(5);
  });
});
