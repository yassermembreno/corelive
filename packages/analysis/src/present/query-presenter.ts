import type { Evidence, GraphEdge, GraphNode } from '@corelive/domain';
import type {
  EvidenceQueryResult,
  NeighborHit,
  PathResult,
} from '@corelive/graph';

import type { SourceEvidenceResult } from '../tools/source-evidence-tool.js';
import {
  dedupeEvidenceLines,
  formatLocation,
  groupReaches,
  formatGroupedReach,
} from './format.js';
import {
  absenceCaveat,
  edgeTypeNoun,
  pathNotFailureCaveat,
  translateNodeType,
} from './relation-phrases.js';

export type PresentQueryOptions = {
  debug?: boolean;
  sourceEvidence?: SourceEvidenceResult | null;
};

function symbolHeader(symbol: GraphNode, debug: boolean): string[] {
  const lines = [
    `Componente: ${symbol.name} (${translateNodeType(symbol.type)})`,
    `Ubicación: ${formatLocation(symbol.location.filePath, symbol.location.startLine, symbol.location.endLine)}`,
  ];
  if (debug) {
    lines.push(`Id: ${symbol.id}`);
  }
  return lines;
}

function hitLocation(node: GraphNode): string {
  return formatLocation(
    node.location.filePath,
    node.location.startLine,
    node.location.endLine,
  );
}

function presentHits(
  title: string,
  emptyMessage: string,
  hits: NeighborHit[],
  debug: boolean,
): string {
  const sections: string[] = [title, ''];
  if (hits.length === 0) {
    sections.push(emptyMessage);
    sections.push(absenceCaveat());
    return sections.join('\n') + '\n';
  }

  const reaches = hits.map((h) => ({
    nodeId: h.node.id,
    name: h.node.name,
    depth: 1,
    edgeType: h.edge.type,
  }));

  for (const g of groupReaches(reaches)) {
    const sample = hits.find((h) => h.node.name === g.name);
    const loc = sample ? ` (${hitLocation(sample.node)})` : '';
    const base = formatGroupedReach(g, debug).replace(/\.$/, '');
    sections.push(`${base}${loc}.`);
  }

  sections.push('');
  sections.push(absenceCaveat());
  return sections.join('\n') + '\n';
}

export function presentWhoCalls(
  symbol: GraphNode,
  hits: NeighborHit[],
  options: PresentQueryOptions = {},
): string {
  const debug = options.debug === true;
  const lines = [
    `Quién llama a ${symbol.name}`,
    ...symbolHeader(symbol, debug),
    '',
  ];
  const body = presentHits(
    'Llamadores:',
    'No se identificaron llamadas entrantes en el grafo indexado.',
    hits,
    debug,
  );
  return (lines.join('\n') + '\n' + body).replace(/\n{3,}/g, '\n\n');
}

export function presentDependencies(
  symbol: GraphNode,
  hits: NeighborHit[],
  options: PresentQueryOptions = {},
): string {
  const debug = options.debug === true;
  const lines = [
    `Dependencias de ${symbol.name}`,
    ...symbolHeader(symbol, debug),
    '',
  ];
  const body = presentHits(
    'Este componente utiliza:',
    'No se identificaron dependencias salientes en el grafo indexado.',
    hits,
    debug,
  );
  return (lines.join('\n') + '\n' + body).replace(/\n{3,}/g, '\n\n');
}

export function presentDependents(
  symbol: GraphNode,
  hits: NeighborHit[],
  options: PresentQueryOptions = {},
): string {
  const debug = options.debug === true;
  const lines = [
    `Dependientes de ${symbol.name}`,
    ...symbolHeader(symbol, debug),
    '',
  ];
  const body = presentHits(
    'Componentes que dependen de él:',
    'No se identificaron dependientes en el grafo indexado.',
    hits,
    debug,
  );
  return (lines.join('\n') + '\n' + body).replace(/\n{3,}/g, '\n\n');
}

export function presentPath(
  from: GraphNode,
  to: GraphNode,
  path: PathResult,
  options: PresentQueryOptions = {},
): string {
  const debug = options.debug === true;
  const lines: string[] = [
    `Camino: ${from.name} → ${to.name}`,
    `Desde: ${from.name} (${formatLocation(from.location.filePath, from.location.startLine, from.location.endLine)})`,
    `Hasta: ${to.name} (${formatLocation(to.location.filePath, to.location.startLine, to.location.endLine)})`,
  ];
  if (debug) {
    lines.push(`Id origen: ${from.id}`);
    lines.push(`Id destino: ${to.id}`);
  }
  lines.push('');

  if (path.status === 'no_path') {
    const reason =
      path.reason === 'MAX_DEPTH_REACHED'
        ? 'No se encontró un camino dentro de la profundidad máxima.'
        : 'No hay un camino dirigido entre estos componentes en el grafo indexado.';
    lines.push(reason);
    lines.push(pathNotFailureCaveat());
    lines.push(absenceCaveat());
    return lines.join('\n') + '\n';
  }

  lines.push(
    `Conclusión: existe un recorrido estructural de ${path.edges.length} arista(s).`,
  );
  lines.push(pathNotFailureCaveat());
  lines.push('');
  lines.push('Recorrido:');
  for (let i = 0; i < path.nodes.length; i += 1) {
    const node = path.nodes[i]!;
    const edge = path.edges[i];
    const loc = formatLocation(
      node.location.filePath,
      node.location.startLine,
      node.location.endLine,
    );
    const idPart = debug ? ` [${node.id}]` : '';
    if (edge) {
      lines.push(
        `- ${node.name}${idPart} (${loc}) —${edgeTypeNoun(edge.type)}→`,
      );
    } else {
      lines.push(`- ${node.name}${idPart} (${loc})`);
    }
  }
  return lines.join('\n') + '\n';
}

function nodeNameById(nodes: Map<string, string>, id: string): string {
  return nodes.get(id) ?? id;
}

export function presentEvidence(
  evidence: EvidenceQueryResult,
  options: PresentQueryOptions = {},
  nameById?: ReadonlyMap<string, string>,
): string {
  const debug = options.debug === true;
  const symbol = evidence.node;
  const lines: string[] = [
    `Evidencia de ${symbol.name}`,
    ...symbolHeader(symbol, debug),
    '',
    'Conclusión: registros de procedencia asociados al símbolo y a sus aristas incidentes.',
    '',
  ];

  const names = nameById ?? new Map<string, string>([[symbol.id, symbol.name]]);

  const nodeRecords = evidence.nodeEvidence.map((e) => ({
    id: e.id,
    filePath: e.filePath,
    location: e.location,
    origin: e.origin,
    source: e.source,
  }));
  const nodeLines = dedupeEvidenceLines(nodeRecords, debug);
  lines.push('Evidencia del nodo:');
  if (nodeLines.length === 0) {
    lines.push('- (ninguna)');
  } else {
    lines.push(...nodeLines);
  }

  lines.push('');
  lines.push('Aristas incidentes:');
  if (evidence.incidentEdges.length === 0) {
    lines.push('- (ninguna)');
  } else {
    const seen = new Set<string>();
    for (const item of evidence.incidentEdges) {
      const src = nodeNameById(names as Map<string, string>, item.edge.source);
      const tgt = nodeNameById(names as Map<string, string>, item.edge.target);
      const key = `${item.edge.type}|${src}|${tgt}|${item.edge.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const idPart = debug ? ` [${item.edge.id}]` : '';
      lines.push(
        `- ${src} —${edgeTypeNoun(item.edge.type)}→ ${tgt}${idPart}`,
      );
      const evLines = dedupeEvidenceLines(
        item.evidence.map((e: Evidence) => ({
          id: e.id,
          filePath: e.filePath,
          location: e.location,
          origin: e.origin,
          source: e.source,
        })),
        debug,
      );
      for (const el of evLines) {
        lines.push(`  ${el}`);
      }
    }
  }

  const sourceContent = options.sourceEvidence?.content;
  if (
    options.sourceEvidence &&
    (options.sourceEvidence.status === 'verified' ||
      options.sourceEvidence.status === 'partial') &&
    sourceContent
  ) {
    const se = options.sourceEvidence;
    lines.push('');
    lines.push(
      `Código fuente (${se.status}${se.resolvedViaAst ? ', AST' : ''}): ${formatLocation(se.filePath ?? symbol.location.filePath, se.startLine, se.endLine)}`,
    );
    lines.push('```');
    lines.push(sourceContent);
    lines.push('```');
  } else if (options.sourceEvidence?.status === 'unavailable') {
    lines.push('');
    lines.push(
      `Código fuente no disponible: ${options.sourceEvidence.reason ?? 'sin detalle'}`,
    );
  }

  lines.push('');
  lines.push(absenceCaveat());
  return lines.join('\n') + '\n';
}

/** Serialize a GraphEdge lightly for --json consumers (unchanged shape elsewhere). */
export function edgeSummary(edge: GraphEdge): {
  id: string;
  type: string;
  source: string;
  target: string;
} {
  return {
    id: edge.id,
    type: edge.type,
    source: edge.source,
    target: edge.target,
  };
}
