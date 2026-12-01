import { EdgeType } from '@corelive/domain';

import type {
  AnalysisReport,
  EvidenceRecord,
  Limitation,
} from '../contracts/analysis-report.js';
import {
  dedupeEvidenceLines,
  formatGroupedReach,
  formatLocation,
  groupReaches,
} from './format.js';
import {
  absenceCaveat,
  translateNodeType,
} from './relation-phrases.js';

export type SourceEvidenceStatus =
  | 'verified'
  | 'partial'
  | 'unavailable'
  | 'not_requested';

export type SourceEvidencePresentation = {
  status: SourceEvidenceStatus;
  filePath?: string;
  startLine?: number;
  endLine?: number;
  snapshotId?: string;
  reason?: string;
  truncated?: boolean;
};

export type PresentReportOptions = {
  debug?: boolean;
  sourceEvidence?: SourceEvidencePresentation | null;
};

const INFERENCE_CODES = new Set([
  'INFERENCE_INVALID',
  'INFERENCE_TIMEOUT',
  'INFERENCE_ERROR',
]);

function limitationPhrase(limitation: Limitation, debug: boolean): string {
  if (INFERENCE_CODES.has(limitation.code)) {
    return debug
      ? `Interpretación del modelo no disponible (${limitation.code}: ${limitation.message}).`
      : 'Interpretación del modelo no disponible; se muestran hechos del grafo.';
  }

  switch (limitation.code) {
    case 'PATH_NOT_FAILURE':
      return 'No se ha demostrado un fallo de ejecución.';
    case 'NEIGHBORHOOD_TRUNCATED':
      return 'Análisis parcial: se alcanzó la profundidad máxima.';
    case 'RATIONALE_ABSENT':
      return 'No hay justificación documental explícita para este componente.';
    case 'CONTAINS_EXCLUDED':
      return 'Las relaciones de contención jerárquica se excluyeron del recorrido de impacto.';
    case 'CONTAINS_INCLUDED':
      return 'Se incluyeron relaciones de contención jerárquica a petición explícita.';
    case 'TEST_EVIDENCE_UNAVAILABLE':
      return 'No hay evidencia de pruebas asociada en este análisis.';
    case 'EXECUTION_TIMEOUT':
      return 'La ejecución supervisada agotó el tiempo disponible.';
    case 'BUDGET_EXHAUSTED':
      return 'Se agotó el presupuesto de llamadas al modelo o de tokens.';
    case 'SPECIALIST_FAILED':
      return debug
        ? `Un especialista falló (${limitation.message}).`
        : 'Un especialista falló; se conservan los hechos del grafo.';
    case 'MERGE_REJECTED':
      return debug
        ? `Se rechazó una contribución (${limitation.message}).`
        : 'Se rechazó una contribución incompatible con el contexto compartido.';
    case 'PENDING_REVIEW':
      return 'Quedan hallazgos sin revisar; no se publicaron como interpretaciones.';
    case 'REVIEW_UNRESOLVED':
      return 'Uno o más hallazgos agotaron rondas de revisión sin aceptación.';
    case 'CODE_SPECIALIST':
    case 'CODE_SPECIALIST_EMPTY':
    case 'IMPACT_SPECIALIST':
      return debug
        ? `[${limitation.code}] ${limitation.message}`
        : 'La interpretación del modelo no aportó hipótesis válidas.';
    default:
      return debug
        ? `[${limitation.code}] ${limitation.message}`
        : /[A-Za-z]{3,}/.test(limitation.message) &&
            !/[áéíóúñ¿¡]/i.test(limitation.message)
          ? `Limitación técnica (${limitation.code}).`
          : limitation.message;
  }
}

function collectEvidenceLines(
  report: AnalysisReport,
  source: SourceEvidencePresentation | null | undefined,
  debug: boolean,
): string[] {
  const records: EvidenceRecord[] = [...report.observed.evidence];
  for (const rel of [
    ...report.observed.localStructure,
    ...report.observed.incidentRelations,
  ]) {
    records.push(...rel.evidence);
  }

  const lines = dedupeEvidenceLines(records, debug);

  if (source && (source.status === 'verified' || source.status === 'partial')) {
    const range =
      source.startLine != null
        ? formatLocation(
            source.filePath ?? '',
            source.startLine,
            source.endLine,
          )
        : source.filePath ?? '(archivo)';
    const note =
      source.status === 'partial'
        ? ' (parcial)'
        : source.truncated
          ? ' (recortado)'
          : '';
    lines.push(
      `- Código fuente verificado: ${range}${note} [snapshot ${source.snapshotId ?? report.snapshotId}]`,
    );
  }

  if (lines.length === 0) {
    lines.push('- No hay registros de evidencia con ubicación en el reporte.');
  }
  return lines;
}

function buildImpactDependencies(report: AnalysisReport, debug: boolean): string[] {
  const impact = report.derived.impact;
  if (!impact) return [];

  const lines: string[] = ['Componentes relacionados:'];
  const all = [
    ...impact.structuralConsumers,
    ...impact.moduleBindings,
    ...impact.references,
  ];

  if (all.length === 0) {
    lines.push('- No se identificaron consumidores en el grafo indexado.');
    lines.push(`- ${absenceCaveat()}`);
    return lines;
  }

  for (const g of groupReaches(all)) {
    lines.push(formatGroupedReach(g, debug));
  }

  if (impact.structuralConsumers.length === 0) {
    lines.push('');
    lines.push('No se identificaron llamadas directas en el grafo.');
  }

  lines.push('');
  lines.push(absenceCaveat());
  return lines;
}

function appendReachSection(
  lines: string[],
  title: string,
  emptyMessage: string,
  reaches: readonly {
    nodeId: string;
    name: string;
    depth: number;
    edgeType: EdgeType | string;
  }[],
  debug: boolean,
): void {
  const grouped = groupReaches(reaches);
  if (grouped.length === 0) {
    lines.push(`- ${emptyMessage}`);
    return;
  }
  lines.push(title);
  for (const g of grouped) {
    lines.push(formatGroupedReach(g, debug));
  }
}

function buildExplainDependencies(report: AnalysisReport, debug: boolean): string[] {
  const explain = report.derived.explain;
  if (!explain) return [];

  const lines: string[] = ['Dependencias:'];

  appendReachSection(
    lines,
    'Quién llama a este componente:',
    'No se identificaron llamadas entrantes en el grafo.',
    explain.callers,
    debug,
  );
  appendReachSection(
    lines,
    'Quién importa este componente:',
    'No se identificaron importaciones entrantes en el grafo.',
    explain.moduleBindings ?? [],
    debug,
  );
  appendReachSection(
    lines,
    'Quién menciona este componente:',
    'No se identificaron menciones entrantes en el grafo.',
    explain.references ?? [],
    debug,
  );

  const outgoingEntries = Object.entries(explain.outgoingByType).filter(
    ([, list]) => list.length > 0,
  );
  if (outgoingEntries.length === 0) {
    lines.push('- No se identificaron dependencias salientes en el grafo.');
  } else {
    lines.push('Este componente utiliza:');
    for (const [type, list] of outgoingEntries) {
      for (const g of groupReaches(
        list.map((r) => ({ ...r, edgeType: type as EdgeType })),
      )) {
        lines.push(formatGroupedReach(g, debug));
      }
    }
  }

  lines.push('');
  lines.push(absenceCaveat());
  return lines;
}

function buildSummary(report: AnalysisReport): string[] {
  const lines: string[] = ['Resumen:'];
  const node = report.observed.node;

  if (report.operation === 'impact' && report.derived.impact) {
    const { structuralConsumers, moduleBindings, references, truncated, maxDepth } =
      report.derived.impact;
    const total =
      structuralConsumers.length + moduleBindings.length + references.length;
    lines.push(
      `Se observaron ${total} componente(s) relacionados con ${node.name} en un recorrido entrante de profundidad máxima ${maxDepth}.`,
    );
    lines.push(
      `Llamadas estructurales: ${structuralConsumers.length}; importaciones: ${moduleBindings.length}; menciones: ${references.length}.`,
    );
    if (truncated) {
      lines.push('El recorrido se truncó al alcanzar la profundidad máxima.');
    }
  } else if (report.derived.explain) {
    const {
      callers,
      moduleBindings = [],
      references = [],
      outgoingByType,
      truncated,
      maxDepth,
    } = report.derived.explain;
    const outgoingCount = Object.values(outgoingByType).reduce(
      (n, list) => n + list.length,
      0,
    );
    lines.push(
      `${node.name}: ${callers.length} llamador(es), ${moduleBindings.length} importación(es) entrante(s), ${references.length} mención(es), ${outgoingCount} dependencia(s) saliente(s) (profundidad máxima ${maxDepth}).`,
    );
    if (truncated) {
      lines.push('El recorrido se truncó al alcanzar la profundidad máxima.');
    }
  }

  // Responsibility hypotheses belong only in the interpretation section.
  return lines;
}

function edgeTypeLabel(type: EdgeType | string): string {
  switch (type) {
    case EdgeType.CALLS:
    case 'CALLS':
      return 'llamada';
    case EdgeType.IMPORTS:
    case 'IMPORTS':
      return 'importación';
    case EdgeType.REFERENCES:
    case 'REFERENCES':
      return 'mención';
    case EdgeType.CONTAINS:
    case 'CONTAINS':
      return 'contención';
    default:
      return String(type);
  }
}

function buildReviewSection(report: AnalysisReport): string[] {
  const lines: string[] = ['Qué conviene revisar:'];

  if (report.operation === 'impact' && report.derived.impact) {
    const candidates = [
      ...report.derived.impact.structuralConsumers.map((r) => ({
        name: r.name,
        kind: edgeTypeLabel(r.edgeType),
      })),
      ...report.derived.impact.moduleBindings.map((r) => ({
        name: r.name,
        kind: edgeTypeLabel(r.edgeType),
      })),
      ...report.derived.impact.references.map((r) => ({
        name: r.name,
        kind: edgeTypeLabel(r.edgeType),
      })),
    ];
    if (candidates.length === 0) {
      lines.push(
        'No hay consumidores conocidos en el grafo; revise el propio componente y su documentación.',
      );
    } else {
      const seen = new Set<string>();
      for (const c of candidates) {
        const key = `${c.name}|${c.kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(
          `- ${c.name} (${c.kind}): revisar si cambia el comportamiento o la interfaz de ${report.observed.node.name}.`,
        );
      }
    }
  } else if (report.derived.explain) {
    const explain = report.derived.explain;
    const items: Array<{ name: string; kind: string }> = [
      ...explain.callers.map((r) => ({
        name: r.name,
        kind: edgeTypeLabel(r.edgeType),
      })),
      ...(explain.moduleBindings ?? []).map((r) => ({
        name: r.name,
        kind: edgeTypeLabel(r.edgeType),
      })),
      ...(explain.references ?? []).map((r) => ({
        name: r.name,
        kind: edgeTypeLabel(r.edgeType),
      })),
    ];
    for (const [type, list] of Object.entries(explain.outgoingByType)) {
      for (const r of list) {
        items.push({ name: r.name, kind: edgeTypeLabel(type) });
      }
    }
    if (items.length === 0) {
      lines.push(
        'No hay relaciones conocidas en el grafo; revise el propio componente y su documentación.',
      );
    } else {
      const seen = new Set<string>();
      for (const item of items) {
        const key = `${item.name}|${item.kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(
          `- ${item.name} (${item.kind}): revisar ante cambios de comportamiento o interfaz.`,
        );
      }
    }
  }

  if (report.inferred?.consequences?.length) {
    for (const c of report.inferred.consequences) {
      lines.push(`- Hipótesis de impacto: ${c.text}`);
    }
  }

  return lines;
}

function buildHypotheses(report: AnalysisReport): string[] {
  if (!report.inferred) return [];
  const lines: string[] = ['Interpretación (hipótesis):'];
  const { responsibility, participation, behavior, motivation, consequences } =
    report.inferred;

  if (responsibility) {
    lines.push(`- Responsabilidad: ${responsibility.text}`);
  }
  if (participation) {
    lines.push(`- Participación: ${participation.text}`);
  }
  if (behavior) {
    lines.push(`- Comportamiento: ${behavior.text}`);
  }
  if (motivation) {
    lines.push(`- Motivación: ${motivation.text}`);
  }
  for (const c of consequences) {
    lines.push(`- Consecuencia: ${c.text}`);
  }

  if (lines.length === 1) {
    return [];
  }
  return lines;
}

function buildLimitations(
  report: AnalysisReport,
  source: SourceEvidencePresentation | null | undefined,
  debug: boolean,
): string[] {
  const lines: string[] = ['Limitaciones:'];
  const seenPhrases = new Set<string>();

  for (const limitation of report.limitations) {
    const phrase = limitationPhrase(limitation, debug);
    if (seenPhrases.has(phrase)) continue;
    seenPhrases.add(phrase);
    lines.push(`- ${phrase}`);
  }

  if (!source || source.status === 'not_requested') {
    lines.push(
      '- No se recuperó código fuente: no se indicó una raíz de repositorio verificada (--repo).',
    );
  } else if (source.status === 'unavailable') {
    lines.push(
      `- Evidencia de código no disponible${source.reason ? `: ${source.reason}` : '.'}`,
    );
  } else if (source.status === 'partial') {
    lines.push(
      `- Evidencia de código parcial${source.reason ? `: ${source.reason}` : '.'}`,
    );
  }

  return lines;
}

/**
 * Deterministic Spanish presentation of an AnalysisReport.
 * Does not call a language model. Graphify ids are omitted unless debug is set.
 */
export function presentReport(
  report: AnalysisReport,
  options: PresentReportOptions = {},
): string {
  const debug = options.debug === true;
  const source = options.sourceEvidence;
  const node = report.observed.node;
  const title =
    report.operation === 'impact'
      ? `Análisis de impacto: ${node.name}`
      : `Explicación: ${node.name}`;

  const sections: string[] = [];

  sections.push(title);
  sections.push(
    `Componente: ${node.name} (${translateNodeType(node.type)})`,
  );
  sections.push(
    `Ubicación: ${formatLocation(node.filePath, node.startLine, node.endLine)}`,
  );
  if (debug) {
    sections.push(`Id: ${node.id}`);
    sections.push(`Snapshot: ${report.snapshotId}`);
  }

  if (report.observed.rationale) {
    sections.push(`Responsabilidad documentada: ${report.observed.rationale}`);
  }

  sections.push('');
  sections.push(...buildSummary(report));

  sections.push('');
  if (report.operation === 'impact') {
    sections.push(...buildImpactDependencies(report, debug));
  } else {
    sections.push(...buildExplainDependencies(report, debug));
  }

  const hypotheses = buildHypotheses(report);
  if (hypotheses.length > 0) {
    sections.push('');
    sections.push(...hypotheses);
  }

  sections.push('');
  sections.push(...buildReviewSection(report));

  sections.push('');
  sections.push('Evidencia:');
  sections.push(...collectEvidenceLines(report, source, debug));

  sections.push('');
  sections.push(...buildLimitations(report, source, debug));

  return sections.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
