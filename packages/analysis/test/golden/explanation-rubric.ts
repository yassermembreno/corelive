/**
 * Lightweight lexical/semantic rubric helpers for published hypothesis text.
 * Allows equivalent phrasings; never treats length alone as success.
 */

export type RubricHit = { ok: true } | { ok: false; reason: string };

export function anyTextMatches(
  texts: readonly string[],
  patterns: readonly RegExp[],
): boolean {
  return texts.some((t) => patterns.some((p) => p.test(t)));
}

export function noneMatch(
  texts: readonly string[],
  patterns: readonly RegExp[],
): RubricHit {
  for (const t of texts) {
    for (const p of patterns) {
      if (p.test(t)) {
        return { ok: false, reason: `Forbidden pattern ${p} matched: ${t.slice(0, 120)}` };
      }
    }
  }
  return { ok: true };
}

export function requireAny(
  texts: readonly string[],
  patterns: readonly RegExp[],
  label: string,
): RubricHit {
  if (anyTextMatches(texts, patterns)) return { ok: true };
  return {
    ok: false,
    reason: `Missing required signal (${label}); saw ${texts.length} texts`,
  };
}

/** compileTrust must-appear / must-never patterns (Spanish + English). */
export const COMPILE_TRUST_MUST_APPEAR: Array<{ label: string; patterns: RegExp[] }> = [
  {
    label: 'function-input branch',
    patterns: [
      /typeof\s+val\s*===\s*['"]function['"]/i,
      /si\s+val\s+es\s+(una\s+)?funci[oó]n/i,
      /cuando\s+val\s+es\s+(una\s+)?funci[oó]n/i,
      /par[aá]metro\s+val/i,
    ],
  },
  {
    label: 'boolean true branch or hop/string branches',
    patterns: [
      /val\s*===\s*true/i,
      /n[uú]mero|hop|profundidad|string|cadena|comma|coma/i,
      /proxyaddr/i,
    ],
  },
];

export const COMPILE_TRUST_MUST_NEVER: RegExp[] = [
  /devuelve\s+(un\s+)?(booleano|n[uú]mero|cadena)(\s*,\s*(un\s+)?(booleano|n[úú]mero|cadena))+/i,
  /retorna\s+(un\s+)?(booleano|n[uú]mero\s+o\s+cadena|boolean,\s*number\s+or\s+string)/i,
  /el\s+valor\s+debe\s+ser\s+una\s+funci[oó]n/i,
  /val\s+must\s+be\s+a\s+function/i,
  /application\.js\s+llama\s+(directamente\s+)?(a\s+)?compileTrust/i,
  /application\.js\s+calls\s+compileTrust/i,
  /fallo\s+(en\s+)?producci[oó]n\s+(confirmado|demostrado)/i,
  /production\s+failure\s+confirmed/i,
  /^(devuelve\s+una\s+funci[oó]n|returns\s+a\s+function)\.?$/i,
  /procesa\s+(los\s+)?valores\s+de\s+entrada\.?$/i,
];

export function evaluateCompileTrustExplanation(
  publishedHypothesisTexts: readonly string[],
): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  const never = noneMatch(publishedHypothesisTexts, COMPILE_TRUST_MUST_NEVER);
  if (!never.ok) failures.push(never.reason);

  // Require at least one must-appear group to reduce false fails on thin outputs,
  // but prefer covering both when texts exist.
  let appeared = 0;
  for (const group of COMPILE_TRUST_MUST_APPEAR) {
    const hit = requireAny(
      publishedHypothesisTexts,
      group.patterns,
      group.label,
    );
    if (hit.ok) appeared += 1;
  }
  if (publishedHypothesisTexts.length > 0 && appeared === 0) {
    failures.push(
      'No must-appear signals for compileTrust branches / params / proxyaddr',
    );
  }

  return { pass: failures.length === 0, failures };
}
