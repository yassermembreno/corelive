import { EdgeType, NodeType } from '@corelive/domain';

export function translateNodeType(type: NodeType | string): string {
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

/** Human phrase for a typed reach at a given depth. Never conflates IMPORTS with calls. */
export function describeRelation(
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

/** Short noun phrase for edge type (query lists). */
export function edgeTypeNoun(edgeType: EdgeType | string): string {
  switch (edgeType) {
    case EdgeType.CALLS:
      return 'llamada estructural';
    case EdgeType.IMPORTS:
      return 'importación';
    case EdgeType.REFERENCES:
      return 'mención';
    case EdgeType.CONTAINS:
      return 'contención jerárquica';
    default:
      return String(edgeType);
  }
}

export function absenceCaveat(): string {
  return 'La ausencia de relaciones en el grafo indexado no demuestra ausencia real de dependencias.';
}

export function pathNotFailureCaveat(): string {
  return 'El recorrido muestra alcanzabilidad estructural, no un fallo de ejecución confirmado.';
}
