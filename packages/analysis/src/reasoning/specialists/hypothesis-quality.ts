/**
 * Deterministic Level-2 checks for functional hypothesis quality.
 * Never promotes interpretations to facts. An optional LLM reviewer may
 * implement SemanticHypothesisReviewer but cannot replace Level-1 validation.
 */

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
 * Default deterministic semantic reviewer used when no LLM adapter is supplied.
 */
export class DeterministicSemanticReviewer implements SemanticHypothesisReviewer {
  review(input: {
    text: string;
    field?: string;
    excerpt: string | null;
    peerTexts: string[];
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
