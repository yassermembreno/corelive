import { EdgeType, NodeType } from '@corelive/domain';

import type {
  AnalysisReport,
  EvidenceRecord,
  Limitation,
} from '../contracts/analysis-report.js';

type Reach = {
  nodeId: string;
  name: string;
  depth: number;
  edgeType: EdgeType | string;
  pathEdgeIds: string[];
};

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

function translateNodeType(type: NodeType | string): string {
  switch (type) {
    case NodeType.FUNCTION:
      return 'función';
    case NodeType.METHOD:
      return 'método';
    case NodeType.FILE:
      return 'archivo';
    case NodeType.CLASS:
      return 'clase';
    case NodeType.MODULE:
      return 'módulo';
    case NodeType.PACKAGE:
      return 'paquete';
    case NodeType.INTERFACE:
      return 'interfaz';
    case NodeType.VARIABLE:
      return 'variable';
    case NodeType.CONSTANT:
      return 'constante';
    case NodeType.TEST:
      return 'prueba';
    case NodeType.DIRECTORY:
      return 'directorio';
    default:
      return String(type).toLowerCase();
  }
}

function describeRelation(
  edgeType: EdgeType | string,
  depth: number,
): string {
  const direct = depth <= 1;
  switch (edgeType) {
    case EdgeType.CALLS:
      return direct
        ? 'dependencia directa por llamada estructural'
        : `dependencia indirecta por llamada estructural (profundidad ${depth})`;
    case EdgeType.IMPORTS:
      return direct
        ? 'dependencia directa por importación'
        : `dependencia indirecta por importación (profundidad ${depth})`;
    case EdgeType.REFERENCES:
      return direct
        ? 'mención directa'
        : `mención indirecta (profundidad ${depth})`;
    case EdgeType.CONTAINS:
      return direct
        ? 'contención jerárquica directa'
        : `contención jerárquica (profundidad ${depth})`;
    default:
      return direct
        ? `relación ${edgeType}`
        : `relación ${edgeType} (profundidad ${depth})`;
  }
}

type GroupedReach = {
  name: string;
  depth: number;
  edgeType: EdgeType | string;
  count: number;
  nodeIds: string[];
};

function groupReaches(reaches: readonly Reach[]): GroupedReach[] {
  const map = new Map<string, GroupedReach>();
  for (const r of reaches) {
    const key = `${r.name}\0${r.depth}\0${r.edgeType}`;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      existing.nodeIds.push(r.nodeId);
    } else {
      map.set(key, {
        name: r.name,
        depth: r.depth,
        edgeType: r.edgeType,
        count: 1,
        nodeIds: [r.nodeId],
      });
    }
  }
  return [...map.values()].sort(
    (a, b) => a.depth - b.depth || a.name.localeCompare(b.name),
  );
}

function formatGroupedReach(group: GroupedReach, debug: boolean): string {
  const relation = describeRelation(group.edgeType, group.depth);
  const label =
    group.count === 1
      ? group.name
      : `${group.count} componentes llamados ${group.name}`;
  const ids =
    debug && group.nodeIds.length > 0
      ? ` [${group.nodeIds.join(', ')}]`
      : '';
  return `- ${label}: ${relation}.${ids}`;
}

function formatLocation(filePath: string, startLine?: number, endLine?: number): string {
  if (startLine != null && endLine != null && endLine !== startLine) {
    return `${filePath}:${startLine}-${endLine}`;
  }
  if (startLine != null) {
    return `${filePath}:${startLine}`;
  }
  return filePath || '(ubicación desconocida)';
}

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
    default:
      return debug
        ? `[${limitation.code}] ${limitation.message}`
        : limitation.message;
  }
}

function collectEvidenceLines(
  report: AnalysisReport,
  source: SourceEvidencePresentation | null | undefined,
  debug: boolean,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();

  const pushEvidence = (records: readonly EvidenceRecord[]) => {
    for (const e of records) {
      const loc = e.filePath
        ? e.location
          ? `${e.filePath} (${e.location})`
          : e.filePath
        : e.location ?? '(sin ubicación)';
      const key = `${e.id}|${loc}|${e.availability}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const avail =
        e.availability === 'valid'
          ? ''
          : e.availability === 'incomplete'
            ? ' [parcial]'
            : ' [ausente]';
      const idPart = debug ? ` ${e.id}` : '';
      lines.push(`- ${loc}${avail}${idPart}`);
    }
  };

  pushEvidence(report.observed.evidence);
  for (const rel of [
    ...report.observed.localStructure,
    ...report.observed.incidentRelations,
  ]) {
    pushEvidence(rel.evidence);
  }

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

function absenceCaveat(): string {
  return 'La ausencia de relaciones en el grafo indexado no demuestra ausencia real de dependencias.';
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

  const grouped = groupReaches(all);
  for (const g of grouped) {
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

function buildExplainDependencies(report: AnalysisReport, debug: boolean): string[] {
  const explain = report.derived.explain;
  if (!explain) return [];

  const lines: string[] = ['Dependencias:'];

  const callers = groupReaches(explain.callers);
  if (callers.length === 0) {
    lines.push('- No se identificaron llamadas entrantes en el grafo.');
  } else {
    lines.push('Quién llama a este componente:');
    for (const g of callers) {
      lines.push(formatGroupedReach(g, debug));
    }
  }

  const outgoingEntries = Object.entries(explain.outgoingByType).filter(
    ([, list]) => list.length > 0,
  );
  if (outgoingEntries.length === 0) {
    lines.push('- No se identificaron dependencias salientes en el grafo.');
  } else {
    lines.push('Este componente utiliza:');
    for (const [type, list] of outgoingEntries) {
      for (const g of groupReaches(list.map((r) => ({ ...r, edgeType: type as EdgeType })))) {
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
    const { callers, outgoingByType, truncated, maxDepth } = report.derived.explain;
    const outgoingCount = Object.values(outgoingByType).reduce(
      (n, list) => n + list.length,
      0,
    );
    lines.push(
      `${node.name} tiene ${callers.length} llamador(es) y ${outgoingCount} dependencia(s) saliente(s) (profundidad máxima ${maxDepth}).`,
    );
    if (truncated) {
      lines.push('El recorrido saliente se truncó al alcanzar la profundidad máxima.');
    }
  }

  if (report.inferred?.responsibility?.text) {
    lines.push(
      `Hipótesis de responsabilidad: ${report.inferred.responsibility.text}`,
    );
  }

  return lines;
}

function buildReviewSection(report: AnalysisReport): string[] {
  const lines: string[] = ['Qué conviene revisar:'];

  if (report.operation === 'impact' && report.derived.impact) {
    const names = new Set(
      [
        ...report.derived.impact.structuralConsumers,
        ...report.derived.impact.moduleBindings,
        ...report.derived.impact.references,
      ].map((r) => r.name),
    );
    if (names.size === 0) {
      lines.push(
        'No hay consumidores conocidos en el grafo; revise el propio componente y su documentación.',
      );
    } else {
      lines.push(
        'Los módulos anteriores podrían requerir revisión si cambia la interfaz de este componente.',
      );
    }
  } else {
    lines.push(
      'Revise los llamadores y las dependencias listadas si cambia el comportamiento o la interfaz.',
    );
  }

  if (report.inferred?.consequences?.length) {
    for (const c of report.inferred.consequences) {
      lines.push(`- Hipótesis: ${c.text}`);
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
