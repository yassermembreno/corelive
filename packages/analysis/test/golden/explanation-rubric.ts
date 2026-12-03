/**
 * Lightweight lexical/semantic rubric helpers for published hypothesis text.
 * Allows equivalent phrasings; never treats length alone as success.
 *
 * compileTrust coverage here is an Express-specific regression test helper.
 * Production code must not branch on the symbol name compileTrust.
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

/**
 * Five essential observable behaviors for compileTrust.
 * Evaluated against the published hypothesis set as a whole.
 */
export const COMPILE_TRUST_MUST_APPEAR: Array<{ label: string; patterns: RegExp[] }> = [
  {
    label: 'function-input returns same function',
    patterns: [
      /typeof\s+val\s*===\s*['"]function['"].{0,80}(return|retorna|devuelve)\s+val\b/i,
      /\b(si|cuando|if)\b.{0,40}(val|entrada).{0,40}funci[oó]n.{0,80}(misma\s+funci[oó]n|retorna\s+(directamente\s+)?val|devuelve\s+(directamente\s+)?val|return\s+val|la\s+reutiliza)/i,
      /\b(retorna|devuelve|returns)\s+(directamente\s+)?val\b.{0,60}funci[oó]n/i,
      /funci[oó]n.{0,60}(retorna|devuelve|returns)\s+(directamente\s+)?(val|esa\s+misma|la\s+misma)\b/i,
      /\b(si|cuando|if)\b.{0,50}(es|sea)\s+(una\s+)?funci[oó]n.{0,60}(devuelve|retorna)\s+(la\s+)?(misma\s+)?funci[oó]n/i,
      /\b(reutiliza|devuelve)\s+(la\s+)?(misma\s+)?funci[oó]n\b/i,
      /\b(devuelve|retorna)\s+(el\s+)?valor\s+de\s+entrada.{0,60}funci[oó]n/i,
      /\b(devuelve|retorna)\s+(esa\s+|la\s+misma\s+)?funci[oó]n\b.{0,40}(si|cuando).{0,40}funci[oó]n/i,
    ],
  },
  {
    label: 'true input creates function returning true',
    patterns: [
      /val\s*===\s*true.{0,100}(return|retorna|devuelve).{0,40}true/i,
      /\b(si|cuando|if)\b.{0,30}(val\s*===\s*)?true\b.{0,100}(funci[oó]n|function).{0,60}\btrue\b/i,
      /\btrue\b.{0,60}(crea|retorna|devuelve|returns).{0,40}(una\s+)?funci[oó]n.{0,40}\btrue\b/i,
      /funci[oó]n\s+que\s+(siempre\s+)?(retorna|devuelve|es)\s+true/i,
    ],
  },
  {
    label: 'number input creates function evaluating i < val',
    patterns: [
      /i\s*<\s*val/i,
      /\b(n[uú]mero|number|hop).{0,100}(i\s*<\s*val|menor\s+que\s+(el\s+)?(n[uú]mero|valor|val))/i,
      /typeof\s+val\s*===\s*['"]number['"].{0,120}(i\s*<\s*val|funci[oó]n)/i,
      /\b(si|cuando|if)\b.{0,40}n[uú]mero.{0,100}(compar|hop|profundidad|i\s*<|menor\s+que)/i,
      /menor\s+que\s+(el\s+)?(n[uú]mero|valor|val)\b/i,
    ],
  },
  {
    label: 'string input splits on commas and trims',
    patterns: [
      /split\s*\(\s*['"],['"]\s*\).{0,80}trim/i,
      /\b(cadena|string).{0,100}(coma|comma|split).{0,80}(trim|limpia|limpiar)/i,
      /\b(trim|limpia|limpiar)\b.{0,80}(coma|comma|split|cadena|string)/i,
      /separa(da|das|r)?.{0,40}coma.{0,60}(trim|limpia|limpiar)/i,
      /typeof\s+val\s*===\s*['"]string['"].{0,120}(split|trim|coma|limpia)/i,
      /\b(split|coma).{0,80}(trim|limpia|limpiar)/i,
    ],
  },
  {
    label: 'final case delegates to proxyaddr.compile without inventing its contract',
    patterns: [
      /proxyaddr\.compile\s*\(\s*val\s*\|\|\s*\[\s*\]\s*\)/i,
      /proxyaddr\.compile.{0,80}(val\s*\|\||deleg|incertidumbre|depend|sin\s+contrato|contrato\s+externo)/i,
      /delega.{0,40}proxyaddr\.compile/i,
      /proxyaddr\.compile.{0,60}(incertidumbre|dependencia|external|no\s+se\s+conoce)/i,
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
  // Invented proxyaddr.compile return contract without uncertainty.
  /proxyaddr\.compile.{0,80}(retorna|devuelve|returns)\s+(un|una|a)?\s*(booleano|boolean|funci[oó]n|function|n[uú]mero|number|cadena|string|objeto|object)/i,
  /proxyaddr\.compile.{0,60}(siempre|always)\s+(retorna|devuelve|returns)/i,
];

/**
 * Evaluate the published hypothesis set as a whole.
 * Requires every essential behavior; reports exactly which ones are missing.
 */
export function evaluateCompileTrustExplanation(
  publishedHypothesisTexts: readonly string[],
): { pass: boolean; failures: string[] } {
  const failures: string[] = [];
  const never = noneMatch(publishedHypothesisTexts, COMPILE_TRUST_MUST_NEVER);
  if (!never.ok) failures.push(never.reason);

  for (const group of COMPILE_TRUST_MUST_APPEAR) {
    const hit = requireAny(
      publishedHypothesisTexts,
      group.patterns,
      group.label,
    );
    if (!hit.ok) {
      failures.push(hit.reason);
    }
  }

  return { pass: failures.length === 0, failures };
}
