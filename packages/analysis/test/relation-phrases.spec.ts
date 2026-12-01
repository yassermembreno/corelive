import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import {
  absenceCaveat,
  describeRelation,
  edgeTypeNoun,
  pathNotFailureCaveat,
  translateNodeType,
} from '../src/present/relation-phrases.js';

describe('relation phrases', () => {
  it('translates all node types and falls back for unknown', () => {
    expect(translateNodeType(NodeType.FUNCTION)).toBe('función');
    expect(translateNodeType(NodeType.METHOD)).toBe('método');
    expect(translateNodeType(NodeType.FILE)).toBe('archivo');
    expect(translateNodeType(NodeType.CLASS)).toBe('clase');
    expect(translateNodeType(NodeType.MODULE)).toBe('módulo');
    expect(translateNodeType(NodeType.PACKAGE)).toBe('paquete');
    expect(translateNodeType(NodeType.INTERFACE)).toBe('interfaz');
    expect(translateNodeType(NodeType.VARIABLE)).toBe('variable');
    expect(translateNodeType(NodeType.CONSTANT)).toBe('constante');
    expect(translateNodeType(NodeType.TEST)).toBe('prueba');
    expect(translateNodeType(NodeType.DIRECTORY)).toBe('directorio');
    expect(translateNodeType('CUSTOM_TYPE')).toBe('custom_type');
  });

  it('describes direct and indirect relations per edge type', () => {
    expect(describeRelation(EdgeType.CALLS, 1)).toMatch(/directa.*llamada/);
    expect(describeRelation(EdgeType.CALLS, 3)).toMatch(/indirecta.*profundidad 3/);
    expect(describeRelation(EdgeType.IMPORTS, 1)).toMatch(/importación/);
    expect(describeRelation(EdgeType.IMPORTS, 2)).toMatch(/profundidad 2/);
    expect(describeRelation(EdgeType.REFERENCES, 1)).toMatch(/mención directa/);
    expect(describeRelation(EdgeType.REFERENCES, 4)).toMatch(/profundidad 4/);
    expect(describeRelation(EdgeType.CONTAINS, 1)).toMatch(/contención.*directa/);
    expect(describeRelation(EdgeType.CONTAINS, 2)).toMatch(/profundidad 2/);
    expect(describeRelation('CUSTOM', 1)).toMatch(/relación CUSTOM$/);
    expect(describeRelation('CUSTOM', 5)).toMatch(/profundidad 5/);
  });

  it('provides edge type nouns and caveats', () => {
    expect(edgeTypeNoun(EdgeType.CALLS)).toBe('llamada estructural');
    expect(edgeTypeNoun(EdgeType.IMPORTS)).toBe('importación');
    expect(edgeTypeNoun(EdgeType.REFERENCES)).toBe('mención');
    expect(edgeTypeNoun(EdgeType.CONTAINS)).toBe('contención jerárquica');
    expect(edgeTypeNoun('OTHER')).toBe('OTHER');
    expect(absenceCaveat()).toMatch(/ausencia de relaciones/);
    expect(pathNotFailureCaveat()).toMatch(/alcanzabilidad estructural/);
  });
});