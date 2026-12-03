/**
 * Deterministic Level-2 checks for functional hypothesis quality.
 * Never promotes interpretations to facts. An optional LLM reviewer may
 * implement SemanticHypothesisReviewer but cannot replace Level-1 validation.
 *
 * Uses structured SemanticFacts (parameters, branches, returns, calls,
 * transformations) as structural authority. Regex is only an auxiliary signal.
 */

import type { SemanticFacts } from '../../tools/semantic-facts-extractor.js';

export type ReviewReasonCode =
  | 'INVALID_EVIDENCE'
  | 'SEMANTIC_CONTRADICTION'
  | 'LOW_UTILITY'
  | 'INSUFFICIENT_COVERAGE';

export type SemanticReviewDecision = {
  status: 'Accepted' | 'RevisionRequested' | 'Rejected';
  reason: string;
  reasonCode?: ReviewReasonCode;
};

export type SemanticHypothesisReviewer = {
  review(input: {
    text: string;
    field?: string;
    excerpt: string | null;
    peerTexts: string[];
    semanticFacts?: SemanticFacts | null;
  }): Promise<SemanticReviewDecision> | SemanticReviewDecision;
};

const TRIVIAL_PATTERNS: RegExp[] = [
  /^returns a function\.?$/i,
  /^compileTrust returns a function\.?$/i,
  /^processes input values\.?$/i,
  /^val is a function\.?$/i,
  /^devuelve una función\.?$/i,
  /^devuelve una función o un objeto.*$/i,
  /^procesa (los )?valores( de entrada)?\.?$/i,
  /^val es una función\.?$/i,
  /^hace algo\.?$/i,
  /^does something\.?$/i,
  /^handles input\.?$/i,
  /^maneja (la )?entrada\.?$/i,
  /^utility function\.?$/i,
  /^función de utilidad\.?$/i,
  /^se invoca con una variable de tipo.*$/i,
  /^la funci[oó]n(\s+\w+)?\s+se invoca con (un |una |el |la )?valor(es)?( de entrada)?\.?$/i,
  /^la funci[oó]n(\s+\w+)?\s+(recibe|acepta|toma)\s+(un |una |el |la )?(par[aá]metro|argumento|valor|entrada).*$/i,
  /^the function(\s+\w+)?\s+(is invoked|is called|receives|takes)\s+(with )?(an? |the )?(parameter|argument|input|value).*$/i,
  /^recibe (un |una |el |la )?(par[aá]metro|argumento|valor)( de entrada)?\.?$/i,
  /^accepts (an? )?(parameter|argument|input|value)\.?$/i,
];

const MIN_SUBSTANTIVE_LEN = 24;

const ABSOLUTE_PATTERNS =
  /\b(debe ser|siempre|always|must be|nunca falla|never fails)\b/i;

const RETURN_CLAIM =
  /\b(retorna|retornan|retorno|devuelve|devuelven|regresa|regresan|return|returns|returning|resultado|sale)\b/i;
const PARAM_CLAIM =
  /\b(parámetro|parametro|parámetros|parametros|entrada|argumento|argument|recibe|input)\b/i;

const EXISTENCE_ONLY =
  /\b(se invoca|is invoked|is called|existe|exists|recibe (un |una |el |la )?(par[aá]metro|argumento|valor)|accepts (an? )?(parameter|argument))\b/i;

/** Verb stems — conjugations (normalizan, reutiliza) must match. */
const PURPOSE_SIGNAL =
  /\b(normaliz|conviert|transform|compil|deleg|eval[uú]|crea|crean|construy|retorn|devuelv|returns?|returning|seleccion|filtr|adapt|resuelv|determin|habilit|conf[ií]a|reutiliz|trust|proxy)/i;

export function isTrivialHypothesisText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_SUBSTANTIVE_LEN) return true;
  return TRIVIAL_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * True when the text only restates that the function/parameter exists,
 * without describing an observable condition, transformation, or return.
 */
export function isExistenceOnlyHypothesis(
  text: string,
  facts?: SemanticFacts | null,
): boolean {
  const trimmed = text.trim();
  if (TRIVIAL_PATTERNS.some((re) => re.test(trimmed))) return true;

  const lower = trimmed.toLowerCase();
  const hasExistence = EXISTENCE_ONLY.test(lower);
  const hasPurpose = PURPOSE_SIGNAL.test(lower);
  const anchors = facts ? countStructuralAnchors(lower, facts) : 0;

  if (hasExistence && !hasPurpose && anchors === 0) return true;

  // Parameter inventory without observable effect.
  if (
    facts &&
    facts.parameters.length > 0 &&
    PARAM_CLAIM.test(lower) &&
    !RETURN_CLAIM.test(lower) &&
    !PURPOSE_SIGNAL.test(lower) &&
    anchors === 0
  ) {
    const onlyParams = facts.parameters.every((p) =>
      lower.includes(p.name.toLowerCase()),
    );
    if (onlyParams) return true;
  }

  return false;
}

export function isExcerptEcho(text: string, excerpt: string | null): boolean {
  if (!excerpt) return false;
  const normalizedText = text.replace(/\s+/g, ' ').trim().toLowerCase();
  const normalizedExcerpt = excerpt.replace(/\s+/g, ' ').trim().toLowerCase();
  if (normalizedText.length < 12) return false;
  if (normalizedExcerpt.includes(normalizedText)) return true;
  // Near-identical copy of a single code line.
  const lines = excerpt
    .split('\n')
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length >= 12);
  return lines.some(
    (line) =>
      normalizedText === line ||
      (line.length > 20 && normalizedText.includes(line)),
  );
}

export function contradictsPeers(text: string, peerTexts: string[]): string | null {
  const lower = text.toLowerCase();
  for (const peer of peerTexts) {
    const p = peer.toLowerCase();
    if (!p || p === lower) continue;
    // Simple polarity contradiction heuristics.
    if (
      (lower.includes('no retorna') || lower.includes('does not return')) &&
      (p.includes('retorna') || p.includes('returns'))
    ) {
      return `Contradicts peer hypothesis: "${peer.slice(0, 80)}"`;
    }
    if (
      (lower.includes('siempre') || lower.includes('always')) &&
      (p.includes('nunca') || p.includes('never'))
    ) {
      return `Contradicts peer hypothesis: "${peer.slice(0, 80)}"`;
    }
  }
  return null;
}

function normalizeSnippet(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Soft/exact coverage of an AST branch condition against hypothesis prose.
 * Shared by the reviewer (utility) and report-adapter (coverage).
 * Only uses signals already present in the condition text — no free vocabulary.
 */
export function branchConditionCovered(
  combined: string,
  conditionText: string,
): boolean {
  const lower = normalizeSnippet(combined);
  const cond = normalizeSnippet(conditionText);
  if (cond.length >= 4 && lower.includes(cond)) return true;

  if (/typeof/.test(cond)) {
    const typeHitWithTypeof = cond.includes('function')
      ? /function|funci[oó]n/.test(lower)
      : cond.includes('number')
        ? /number|n[uú]mero/.test(lower)
        : cond.includes('string')
          ? /string|cadena/.test(lower)
          : cond.includes('boolean')
            ? /boolean|booleano/.test(lower)
            : cond.includes('true')
              ? /\btrue\b/.test(lower)
              : false;
    // With typeof present in prose, type token is enough.
    if (/typeof/.test(lower) && typeHitWithTypeof) return true;
    // Without typeof: require predicate phrasing ("es una función"), not
    // merely naming the symbol as "la función…".
    if (cond.includes('function') && /\b(es|sea)\s+(una\s+)?funci[oó]n\b/.test(lower)) {
      return true;
    }
    if (
      cond.includes('number') &&
      /\b(es|sea)\s+(un\s+)?(n[uú]mero|number)\b/.test(lower)
    ) {
      return true;
    }
    if (
      cond.includes('string') &&
      /\b(es|sea)\s+(una?\s+)?(cadena|string)\b/.test(lower)
    ) {
      return true;
    }
  }

  if (/\btrue\b/.test(cond) && /\btrue\b/.test(lower)) return true;
  if (/\bfalse\b/.test(cond) && /\bfalse\b/.test(lower)) return true;

  return false;
}

/**
 * List observable AST anchors from facts that do not overlap the given texts.
 * Used for limitation messages and actionable revision feedback.
 */
export function listUncoveredSemanticAnchors(
  hypothesisTexts: readonly string[],
  facts: SemanticFacts,
): string[] {
  const combined = hypothesisTexts.join('\n').toLowerCase();
  const missing: string[] = [];

  for (const b of facts.branches) {
    if (b.kind !== 'if' && b.kind !== 'switch' && b.kind !== 'ternary') continue;
    if (!b.conditionText) continue;
    if (!branchConditionCovered(combined, b.conditionText)) {
      missing.push(`rama: ${normalizeSnippet(b.conditionText).slice(0, 60)}`);
    }
  }

  for (const r of facts.returns) {
    if (r.kind === 'external_call' && r.callee) {
      const callee = normalizeSnippet(r.callee);
      if (callee.length >= 3 && !combined.includes(callee)) {
        missing.push(`retorno: ${callee}`);
      }
      continue;
    }
    const rt = normalizeSnippet(r.text);
    if (r.kind === 'identifier') continue;
    if (
      rt.length >= 6 &&
      !combined.includes(rt.slice(0, Math.min(rt.length, 40)))
    ) {
      missing.push(`retorno: ${rt.slice(0, 40)}`);
    }
  }

  for (const t of facts.transformations) {
    const expr = normalizeSnippet(t.expressionText);
    const covered =
      (expr.length >= 4 &&
        combined.includes(expr.slice(0, Math.min(expr.length, 40)))) ||
      (/split/.test(expr) && /split|coma|comma/.test(combined)) ||
      (/trim/.test(expr) && /\btrim\b|limpia|limpiar/.test(combined));
    if (!covered && expr.length >= 4) {
      missing.push(`transform: ${expr.slice(0, 40)}`);
    }
  }

  for (const c of facts.calls) {
    const callee = normalizeSnippet(c.callee);
    if (callee.length >= 3 && !combined.includes(callee)) {
      missing.push(`call: ${callee}`);
    }
  }

  return [...new Set(missing)];
}

function formatUncoveredAnchorHint(
  text: string,
  facts: SemanticFacts,
): string {
  const uncovered = listUncoveredSemanticAnchors([text], facts).slice(0, 4);
  if (uncovered.length === 0) return '';
  return ` Anclas a citar: ${uncovered.join('; ')}.`;
}

/**
 * For multi-branch (≥4) symbols, external_call and split/trim transforms are
 * distinctive signals that must appear when the field summarizes observable behavior.
 */
function listMultiBranchCriticalGaps(
  lower: string,
  facts: SemanticFacts | null | undefined,
): string[] {
  if (!facts) return [];
  const branchHeavy = facts.branches.filter(
    (b) => b.kind === 'if' || b.kind === 'switch' || b.kind === 'ternary',
  ).length;
  if (branchHeavy < 4) return [];

  const missing: string[] = [];
  for (const r of facts.returns) {
    if (r.kind !== 'external_call' || !r.callee) continue;
    if (!lower.includes(r.callee.toLowerCase())) {
      missing.push(`retorno: ${normalizeSnippet(r.callee)}`);
    }
  }
  const hasSplitTrim = facts.transformations.some((t) =>
    /split|trim/.test(t.expressionText),
  );
  if (hasSplitTrim) {
    const coversSplit = /split|coma|comma/.test(lower);
    const coversTrim = /\btrim\b|limpia|limpiar/.test(lower);
    if (!coversSplit || !coversTrim) {
      missing.push('transform: split/coma + trim');
    }
  }
  return missing;
}

/**
 * Count how many structured AST anchors the text overlaps.
 * Uses parameters, branches, returns, calls, and transformations.
 */
export function countStructuralAnchors(
  text: string,
  facts: SemanticFacts,
): number {
  const lower = normalizeSnippet(text);
  let hits = 0;

  for (const b of facts.branches) {
    if (!b.conditionText) continue;
    if (branchConditionCovered(lower, b.conditionText)) {
      hits += 1;
    }
  }

  for (const r of facts.returns) {
    const rt = normalizeSnippet(r.text);
    if (r.kind === 'external_call' && r.callee) {
      const callee = normalizeSnippet(r.callee);
      if (callee.length >= 3 && lower.includes(callee)) hits += 1;
      continue;
    }
    if (r.kind === 'identifier') {
      // Require a word-boundary mention plus a return verb — avoid matching
      // "val" inside "valores".
      if (
        rt.length >= 2 &&
        new RegExp(`\\b${escapeRegExp(rt)}\\b`).test(lower) &&
        RETURN_CLAIM.test(lower)
      ) {
        hits += 1;
      }
      continue;
    }
    if (
      r.kind === 'function' &&
      /i\s*<\s*val/.test(r.text) &&
      (/i\s*<\s*val/.test(lower) ||
        /menor\s+que\s+(el\s+)?(n[uú]mero|valor|val)\b/.test(lower))
    ) {
      hits += 1;
      continue;
    }
    if (
      rt.length >= 6 &&
      lower.includes(rt.slice(0, Math.min(rt.length, 40)))
    ) {
      hits += 1;
    }
  }

  for (const c of facts.calls) {
    const callee = normalizeSnippet(c.callee);
    if (callee.length >= 3 && lower.includes(callee)) hits += 1;
  }

  for (const t of facts.transformations) {
    const expr = normalizeSnippet(t.expressionText);
    if (expr.length >= 4 && lower.includes(expr.slice(0, Math.min(expr.length, 40)))) {
      hits += 1;
      continue;
    }
    if (/split/.test(expr) && /split|coma|comma/.test(lower)) hits += 1;
    if (/trim/.test(expr) && /\btrim\b|limpia|limpiar/.test(lower)) hits += 1;
  }

  return hits;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Field-aware utility checks using structured SemanticFacts.
 */
export function reviewFieldUtility(
  text: string,
  field: string | undefined,
  facts: SemanticFacts | null | undefined,
): SemanticReviewDecision | null {
  if (!field) return null;
  const lower = text.toLowerCase();

  if (isExistenceOnlyHypothesis(text, facts)) {
    return {
      status: 'RevisionRequested',
      reason:
        'La hipótesis solo repite la existencia del parámetro o de la función; describa un propósito, condición, transformación o retorno observable.',
      reasonCode: 'LOW_UTILITY',
    };
  }

  if (field === 'responsibility') {
    const anchors = facts ? countStructuralAnchors(lower, facts) : 0;
    // Authority: one or more AST anchors is enough — do not demand PURPOSE_SIGNAL stems.
    if (anchors >= 1) {
      // ok
    } else if (!PURPOSE_SIGNAL.test(lower)) {
      const hint = facts ? formatUncoveredAnchorHint(text, facts) : '';
      return {
        status: 'RevisionRequested',
        reason:
          'responsibility debe describir el propósito observable (qué hace con la entrada), no el inventario de argumentos.' +
          hint,
        reasonCode: 'LOW_UTILITY',
      };
    } else {
      // Purpose verb alone is not enough when multiple observable branches exist.
      const branchHeavy =
        !!facts &&
        facts.branches.filter(
          (b) => b.kind === 'if' || b.kind === 'switch' || b.kind === 'ternary',
        ).length >= 2;
      if (branchHeavy) {
        const hint = facts ? formatUncoveredAnchorHint(text, facts) : '';
        return {
          status: 'RevisionRequested',
          reason:
            'responsibility debe anclar al menos una condición, retorno o transformación observable en semanticFacts.' +
            hint,
          reasonCode: 'LOW_UTILITY',
        };
      }
    }
  }

  if (field === 'behavior') {
    if (!facts) {
      // Without facts, require at least a condition/return signal in the prose.
      if (
        !RETURN_CLAIM.test(lower) &&
        !/\b(si |cuando|if |rama|branch|caso)\b/i.test(lower)
      ) {
        return {
          status: 'RevisionRequested',
          reason:
            'behavior debe explicar al menos una condición, transformación o retorno respaldado.',
          reasonCode: 'LOW_UTILITY',
        };
      }
      return null;
    }
    const anchors = countStructuralAnchors(lower, facts);
    const branchHeavy = facts.branches.filter(
      (b) => b.kind === 'if' || b.kind === 'switch' || b.kind === 'ternary',
    ).length;
    // Multi-branch symbols need several AST anchors in behavior so revise
    // feedback can push coverage before publish; single-branch still needs 1.
    const required = branchHeavy >= 4 ? 4 : branchHeavy >= 2 ? 2 : 1;

    const missingCritical = listMultiBranchCriticalGaps(lower, facts);

    if (anchors >= required && missingCritical.length === 0) return null;
    const hint = formatUncoveredAnchorHint(text, facts);
    const criticalHint =
      missingCritical.length > 0
        ? ` Obligatorias aún: ${[...new Set(missingCritical)].slice(0, 3).join('; ')}.`
        : '';
    return {
      status: 'RevisionRequested',
      reason:
        `behavior debe anclar al menos ${required} condición(es)/retorno(s)/transformación(es) de semanticFacts (tiene ${anchors}).` +
        criticalHint +
        hint,
      reasonCode: 'LOW_UTILITY',
    };
  }

  if (field === 'participation') {
    if (!facts) {
      if (
        !/\b(import|llama|calls|caller|call|relaci[oó]n|consumer|consumidor|participa)\b/i.test(
          lower,
        )
      ) {
        // Close without LLM revise: null is the correct representation.
        return {
          status: 'Rejected',
          reason:
            'participation debe aportar una interacción o relación respaldada; use null si no hay evidencia.',
          reasonCode: 'LOW_UTILITY',
        };
      }
      return null;
    }
    const hasCallAnchor =
      facts.calls.some((c) => lower.includes(c.callee.toLowerCase())) ||
      facts.returns.some(
        (r) =>
          r.kind === 'external_call' &&
          r.callee != null &&
          lower.includes(r.callee.toLowerCase()),
      );
    const hasRelationSignal =
      /\b(import|llama|calls|caller|call|relaci[oó]n|consumer|consumidor|delega|proxyaddr)\b/i.test(
        lower,
      );
    if (!hasCallAnchor && !hasRelationSignal) {
      return {
        status: 'Rejected',
        reason:
          'participation no aporta interacción o relación respaldada; use null si no existe evidencia.',
        reasonCode: 'LOW_UTILITY',
      };
    }
  }

  return null;
}

/**
 * Contrast hypothesis text with deterministic AST facts.
 * Rejects attributing parameter-only types to returns; rejects strong
 * absolutes when multiple branches exist; requires uncertainty for external_call returns.
 */
export function reviewAgainstSemanticFacts(
  text: string,
  facts: SemanticFacts | null | undefined,
  field?: string,
): SemanticReviewDecision | null {
  if (!facts) return null;
  const lower = text.toLowerCase();

  const paramTypeHints = facts.parameters
    .map((p) => p.typeText?.toLowerCase())
    .filter((t): t is string => Boolean(t && t.length > 1));
  const paramNames = facts.parameters.map((p) => p.name.toLowerCase());
  const returnKinds = new Set(facts.returns.map((r) => r.kind));
  const hasExternalReturn = facts.returns.some((r) => r.kind === 'external_call');
  const branchCount = facts.branches.filter(
    (b) => b.kind === 'if' || b.kind === 'switch' || b.kind === 'ternary',
  ).length;

  // Parameter types attributed as return types.
  if (RETURN_CLAIM.test(lower) && paramTypeHints.length > 0) {
    const compactLower = lower.replace(/\s+/g, '');
    for (const hint of paramTypeHints) {
      const compact = hint.replace(/\s+/g, '');
      if (
        compact.length >= 3 &&
        compactLower.includes(compact) &&
        !facts.returns.some((r) =>
          r.text.toLowerCase().replace(/\s+/g, '').includes(compact),
        )
      ) {
        // "typeof val === 'function'" describing an input check is OK if
        // the text also mentions the parameter as input.
        const mentionsParamAsInput =
          PARAM_CLAIM.test(lower) &&
          paramNames.some((n) => lower.includes(n));
        const claimsReturnIsThatType =
          /\b(retorna|devuelve|regresa|returns)\b.{0,40}\b(function|función|boolean|booleano|number|n[uú]mero|string|cadena|object|objeto)\b/i.test(
            text,
          ) ||
          /\b(function|función|boolean|booleano|number|n[uú]mero|string|cadena|object|objeto)\b.{0,40}\b(retorna|devuelve|regresa|returns)\b/i.test(
            text,
          );
        if (claimsReturnIsThatType && !mentionsParamAsInput) {
          return {
            status: 'RevisionRequested',
            reason: `No atribuya el tipo de parámetro (${hint}) al valor de retorno; contraste parameters vs returns en semanticFacts.`,
            reasonCode: 'SEMANTIC_CONTRADICTION',
          };
        }
        if (
          claimsReturnIsThatType &&
          hasExternalReturn &&
          !lower.includes('proxyaddr') &&
          !lower.includes('incertidumbre') &&
          !lower.includes('depend')
        ) {
          return {
            status: 'RevisionRequested',
            reason:
              'El retorno delega a una llamada externa; no afirme un tipo de retorno fuerte sin incertidumbre o dependencia explícita.',
            reasonCode: 'SEMANTIC_CONTRADICTION',
          };
        }
      }
    }
  }

  // Parameter-as-return confusion: claiming the overall return "is a function"
  // because a parameter (e.g. val) may be a function, while returns also include
  // external_call / mixed kinds across branches.
  const claimsOverallReturnIsFunction =
    /\b(retorna|devuelve|regresa|returns)\b.{0,40}\b(una )?funci[oó]n\b/i.test(
      text,
    ) ||
    /\breturns a function\b/i.test(text) ||
    /\bel retorno es una funci[oó]n\b/i.test(text);
  // Only flag explicit scalar return-type claims ("regresa un booleano"),
  // not nearby words like "si es número, retorna una función".
  const claimsOverallReturnIsScalar =
    /\b(retorna|devuelve|regresa|returns)\s+(un |una |a )?(valor\s+)?(booleano|boolean|n[uú]mero|number|cadena|string)\b/i.test(
      text,
    ) ||
    /\bel retorno es (un |una )?(booleano|boolean|n[uú]mero|number|cadena|string)\b/i.test(
      text,
    ) ||
    /\breturns? (a )?(boolean|number|string)\b/i.test(text);
  // Explicit "return type comes from parameter type" confusion.
  const paramTypedAsReturn =
    RETURN_CLAIM.test(lower) &&
    PARAM_CLAIM.test(lower) &&
    /\b(porque|because|ya que|puesto que)\b/i.test(text) &&
    /\b(string|number|boolean|funci[oó]n|function)\b/i.test(text) &&
    paramNames.some((n) => lower.includes(n));
  if (paramTypedAsReturn) {
    return {
      status: 'RevisionRequested',
      reason:
        'No confunda el tipo del parámetro de entrada con el tipo de retorno; contraste parameters vs returns en semanticFacts.',
      reasonCode: 'SEMANTIC_CONTRADICTION',
    };
  }

  // Invented PascalCase type names not present in AST facts / excerpt anchors.
  const inventedType =
    /\b([A-Z][A-Za-z0-9]*(?:Type|Tipo|Error|Result|Inventado|Invented)[A-Za-z0-9]*)\b/.exec(
      text,
    );
  if (inventedType) {
    const name = inventedType[1]!.toLowerCase();
    const knownInFacts =
      facts.returns.some((r) => r.text.toLowerCase().includes(name)) ||
      facts.calls.some((c) => c.callee.toLowerCase().includes(name)) ||
      facts.limitations.some((l) => l.toLowerCase().includes(name));
    if (!knownInFacts) {
      return {
        status: 'RevisionRequested',
        reason: `Tipo o contrato externo inventado (${inventedType[1]}); no aparece en semanticFacts.`,
        reasonCode: 'SEMANTIC_CONTRADICTION',
      };
    }
  }
  if (
    (claimsOverallReturnIsFunction || claimsOverallReturnIsScalar) &&
    hasExternalReturn &&
    returnKinds.size > 1
  ) {
    const mentionsBranches =
      lower.includes('rama') ||
      lower.includes('si ') ||
      lower.includes('cuando') ||
      lower.includes('proxyaddr') ||
      lower.includes('depend') ||
      lower.includes('typeof') ||
      lower.includes('de lo contrario') ||
      lower.includes('otherwise');
    // Scalar overall returns are never justified when external_call is present.
    if (claimsOverallReturnIsScalar) {
      return {
        status: 'RevisionRequested',
        reason:
          'semanticFacts: no afirme un retorno booleano/número/cadena global; hay retornos mixtos incluyendo llamada externa — describa por rama sin inventar el tipo.',
        reasonCode: 'SEMANTIC_CONTRADICTION',
      };
    }
    if (!mentionsBranches) {
      return {
        status: 'RevisionRequested',
        reason:
          'semanticFacts: no confunda tipos de entrada (parámetros) con el retorno; hay retornos mixtos incluyendo llamada externa — describa por rama.',
        reasonCode: 'SEMANTIC_CONTRADICTION',
      };
    }
  }

  if (hasExternalReturn && RETURN_CLAIM.test(lower)) {
    const externalCallees = facts.returns
      .filter((r) => r.kind === 'external_call' && r.callee)
      .map((r) => r.callee!.toLowerCase());
    const mentionsExternalCallee = externalCallees.some((c) =>
      lower.includes(c),
    );
    const strongTyping =
      /\b(siempre retorna|siempre devuelve|tipo de retorno es)\b/i.test(text) ||
      (mentionsExternalCallee &&
        /\b(retorna|devuelve|returns)\s+(un|una|a)?\s*(funci[oó]n|function|booleano|boolean|n[uú]mero|number|cadena|string|objeto|object)\b/i.test(
          text,
        ));
    // Mentioning the callee name alone is NOT uncertainty — require an
    // explicit hedge so invented external contracts are rejected.
    const hasUncertainty =
      lower.includes('incertidumbre') ||
      lower.includes('depend') ||
      lower.includes('external') ||
      lower.includes('no se conoce') ||
      lower.includes('sin contrato') ||
      lower.includes('contrato externo') ||
      lower.includes('uncertain') ||
      lower.includes('unknown');
    if (strongTyping && !hasUncertainty) {
      return {
        status: 'RevisionRequested',
        reason: `Retorno vía llamada externa (${facts.returns.find((r) => r.kind === 'external_call')?.callee ?? 'unknown'}); exija incertidumbre o dependencia explícita.`,
        reasonCode: 'SEMANTIC_CONTRADICTION',
      };
    }
  }

  if (branchCount >= 2 && ABSOLUTE_PATTERNS.test(text) && field !== 'consequence') {
    const mentionsBranches =
      lower.includes('rama') ||
      lower.includes('si ') ||
      lower.includes('cuando') ||
      lower.includes('branch') ||
      lower.includes('caso');
    if (!mentionsBranches) {
      return {
        status: 'RevisionRequested',
        reason: `Hay ${branchCount} ramas observables en semanticFacts; evite absolutos ("siempre"/"debe ser") sin cobertura parcial de ramas.`,
        reasonCode: 'SEMANTIC_CONTRADICTION',
      };
    }
  }

  if (
    branchCount >= 2 &&
    RETURN_CLAIM.test(lower) &&
    ABSOLUTE_PATTERNS.test(text) &&
    !lower.includes('rama') &&
    !lower.includes('si ')
  ) {
    return {
      status: 'RevisionRequested',
      reason:
        'Afirmación total de retorno incompatible con múltiples ramas; describa el retorno por rama.',
      reasonCode: 'SEMANTIC_CONTRADICTION',
    };
  }

  void returnKinds;
  return null;
}

/**
 * Default deterministic semantic reviewer used when no LLM adapter is supplied.
 */
export class DeterministicSemanticReviewer implements SemanticHypothesisReviewer {
  review(input: {
    text: string;
    field?: string;
    excerpt: string | null;
    peerTexts: string[];
    semanticFacts?: SemanticFacts | null;
  }): SemanticReviewDecision {
    if (isTrivialHypothesisText(input.text)) {
      return {
        status: 'RevisionRequested',
        reason:
          'Explicación funcional trivial o demasiado genérica; describa entradas, ramas y retornos observables en la evidencia.',
        reasonCode: 'LOW_UTILITY',
      };
    }
    if (isExcerptEcho(input.text, input.excerpt)) {
      return {
        status: 'RevisionRequested',
        reason:
          'La hipótesis solo repite un fragmento de código; interprete el comportamiento con parámetros, condiciones y retornos.',
        reasonCode: 'LOW_UTILITY',
      };
    }
    const peer = contradictsPeers(input.text, input.peerTexts);
    if (peer) {
      return {
        status: 'RevisionRequested',
        reason: peer,
        reasonCode: 'SEMANTIC_CONTRADICTION',
      };
    }

    const utility = reviewFieldUtility(
      input.text,
      input.field,
      input.semanticFacts,
    );
    if (utility) {
      return utility;
    }

    const againstFacts = reviewAgainstSemanticFacts(
      input.text,
      input.semanticFacts,
      input.field,
    );
    if (againstFacts) {
      return againstFacts;
    }

    if (input.field === 'consequence') {
      const lower = input.text.toLowerCase();
      const hasCandidate =
        lower.includes('candidato') ||
        lower.includes('revisar') ||
        lower.includes('import') ||
        lower.includes('application') ||
        lower.includes('caller') ||
        lower.includes('consumidor');
      const hasUncertainty =
        lower.includes('incertidumbre') ||
        lower.includes('limitaci') ||
        lower.includes('no confirm') ||
        lower.includes('no se ha demostrado') ||
        lower.includes('alcance');
      if (!hasCandidate || !hasUncertainty) {
        return {
          status: 'RevisionRequested',
          reason:
            'Cada consecuencia debe nombrar el componente candidato a revisión, la justificación estructural y la incertidumbre (no repetir la explicación funcional).',
          reasonCode: 'LOW_UTILITY',
        };
      }
    }
    // Unverifiable but non-trivial interpretations remain hypotheses (Accepted
    // as publishable hypotheses, not facts).
    return {
      status: 'Accepted',
      reason:
        'Hypothesis passed quality heuristics (remains epistemic hypothesis)',
    };
  }
}
