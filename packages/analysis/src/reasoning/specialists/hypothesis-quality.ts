/**
 * Deterministic Level-2 checks for functional hypothesis quality.
 * Never promotes interpretations to facts. An optional LLM reviewer may
 * implement SemanticHypothesisReviewer but cannot replace Level-1 validation.
 */

import type { SemanticFacts } from '../../tools/semantic-facts-extractor.js';

export type SemanticReviewDecision = {
  status: 'Accepted' | 'RevisionRequested' | 'Rejected';
  reason: string;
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
];

const MIN_SUBSTANTIVE_LEN = 24;

const ABSOLUTE_PATTERNS =
  /\b(debe ser|siempre|always|must be|nunca falla|never fails)\b/i;

const RETURN_CLAIM =
  /\b(retorna|retornan|retorno|devuelve|devuelven|return|returns|returning|resultado|sale)\b/i;
const PARAM_CLAIM =
  /\b(parámetro|parametro|parámetros|parametros|entrada|argumento|argument|recibe|input)\b/i;

export function isTrivialHypothesisText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_SUBSTANTIVE_LEN) return true;
  return TRIVIAL_PATTERNS.some((re) => re.test(trimmed));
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
          /\b(retorna|devuelve|returns)\b.{0,40}\b(function|función|boolean|number|string|object)\b/i.test(
            text,
          ) ||
          /\b(function|función|boolean|number|string|object)\b.{0,40}\b(retorna|devuelve|returns)\b/i.test(
            text,
          );
        if (claimsReturnIsThatType && !mentionsParamAsInput) {
          return {
            status: 'RevisionRequested',
            reason: `No atribuya el tipo de parámetro (${hint}) al valor de retorno; contraste parameters vs returns en semanticFacts.`,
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
          };
        }
      }
    }
  }

  // Parameter-as-return confusion: claiming the overall return "is a function"
  // because a parameter (e.g. val) may be a function, while returns also include
  // external_call / mixed kinds across branches.
  const claimsOverallReturnIsFunction =
    /\b(retorna|devuelve|returns)\b.{0,40}\b(una )?funci[oó]n\b/i.test(text) ||
    /\breturns a function\b/i.test(text) ||
    /\bel retorno es una funci[oó]n\b/i.test(text);
  if (
    claimsOverallReturnIsFunction &&
    paramNames.some((n) => lower.includes(n)) &&
    hasExternalReturn &&
    returnKinds.size > 1
  ) {
    const mentionsBranches =
      lower.includes('rama') ||
      lower.includes('si ') ||
      lower.includes('cuando') ||
      lower.includes('proxyaddr') ||
      lower.includes('depend');
    if (!mentionsBranches) {
      return {
        status: 'RevisionRequested',
        reason:
          'semanticFacts: no confunda tipos de entrada (parámetros) con el retorno; hay retornos mixtos incluyendo llamada externa — describa por rama.',
      };
    }
  }

  if (hasExternalReturn && RETURN_CLAIM.test(lower)) {
    const strongTyping =
      /\b(siempre retorna|siempre devuelve|retorna (un |una )?(función|function|boolean|número|number|string)|tipo de retorno es)\b/i.test(
        text,
      );
    const hasUncertainty =
      lower.includes('incertidumbre') ||
      lower.includes('depend') ||
      lower.includes('proxyaddr') ||
      lower.includes('external') ||
      lower.includes('no se conoce') ||
      lower.includes('sin contrato');
    if (strongTyping && !hasUncertainty) {
      return {
        status: 'RevisionRequested',
        reason: `Retorno vía llamada externa (${facts.returns.find((r) => r.kind === 'external_call')?.callee ?? 'unknown'}); exija incertidumbre o dependencia explícita.`,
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
      };
    }
    if (isExcerptEcho(input.text, input.excerpt)) {
      return {
        status: 'RevisionRequested',
        reason:
          'La hipótesis solo repite un fragmento de código; interprete el comportamiento con parámetros, condiciones y retornos.',
      };
    }
    const peer = contradictsPeers(input.text, input.peerTexts);
    if (peer) {
      return {
        status: 'RevisionRequested',
        reason: peer,
      };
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
