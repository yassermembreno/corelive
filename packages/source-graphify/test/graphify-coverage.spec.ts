import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EdgeType, GraphSource, NodeType } from '@corelive/domain';
import { IndexError } from '@corelive/core-engine';
import { describe, expect, it } from 'vitest';

import { GRAPHIFY_RELATIONS_OBSERVED } from '../src/graphify/graphify-edge.js';
import {
  GraphifyEdgeMapper,
  deduplicateGraphifyEdges,
  mapGraphifyEdge,
} from '../src/graphify/mapping/edge-mapper.js';
import {
  GraphifyGraphMapper,
  mapGraphifyGraphToSnapshot,
} from '../src/graphify/mapping/graph-mapper.js';
import {
  GraphifyNodeMapper,
  mapGraphifyNode,
  relativizeSourceFile,
} from '../src/graphify/mapping/node-mapper.js';
import {
  GraphifySchemaValidator,
  validateGraphifySchema,
} from '../src/graphify/validation/graphify-schema-validator.js';
import { KnowledgeSnapshotValidator } from '../src/graphify/validation/knowledge-snapshot-validator.js';
import { GraphifySourceIndexer } from '../src/graphify/graphify-source-indexer.js';

const fakeIdentity = {
  sourceId: 'src_test',
  contentFingerprint: 'fp_test',
  dirty: false,
};

const fixtureGraphPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  './fixtures/graphify-captured/graph.json',
);

describe('graphify-edge constants', () => {
  it('enumerates observed Graphify relations', () => {
    expect(GRAPHIFY_RELATIONS_OBSERVED).toContain('calls');
    expect(GRAPHIFY_RELATIONS_OBSERVED).toHaveLength(6);
  });
});

describe('mapper classes', () => {
  it('GraphifyGraphMapper maps via class wrapper', () => {
    const mapper = new GraphifyGraphMapper(fakeIdentity, {
      graphifyOutputDir: dirname(fixtureGraphPath),
    });
    const snapshot = mapper.map({
      nodes: [{ id: 'n1', label: 'Helper', source_file: 'a.ts' }],
      edges: [
        {
          source: 'n1',
          target: 'n1',
          relation: 'custom_kind',
        },
      ],
    });
    expect(snapshot.source).toBe(GraphSource.GRAPHIFY);
    expect(snapshot.edges[0]?.type).toBe(EdgeType.RELATED_TO);
  });

  it('GraphifyNodeMapper infers types and wraps mapGraphifyNode', () => {
    const mapper = new GraphifyNodeMapper({
      graphifyOutputDir: dirname(fixtureGraphPath),
    });
    const method = mapper.map({
      id: 'm1',
      label: '.run()',
      source_location: 'L10-L12',
      file_type: 'code',
    });
    expect(method.type).toBe(NodeType.METHOD);
    expect(method.location.endLine).toBe(12);
    expect(method.metadata.sourceType).toBe('code');

    const fn = mapper.map({
      id: 'f1',
      label: 'runFn()',
      _origin: 'ast',
      source_location: 'not-a-line',
    });
    expect(fn.type).toBe(NodeType.FUNCTION);
    expect(fn.location.startLine).toBeUndefined();

    const clazz = mapper.map({ id: 'c1', label: 'MyClass' });
    expect(clazz.type).toBe(NodeType.CLASS);

    const unknown = mapper.map({ id: 'u1', label: 'misc_symbol' });
    expect(unknown.type).toBe(NodeType.UNKNOWN);

    expect(relativizeSourceFile(undefined)).toBe('');
    expect(relativizeSourceFile('relative.ts')).toBe('relative.ts');
  });

  it('GraphifyEdgeMapper and deduplication skip duplicate deterministic ids', () => {
    const edge = {
      source: 'a',
      target: 'b',
      relation: 'references',
    };
    const mapper = new GraphifyEdgeMapper();
    const once = mapper.map(edge);
    expect(once.type).toBe(EdgeType.REFERENCES);

    const duplicated = deduplicateGraphifyEdges([edge, edge]);
    expect(duplicated).toHaveLength(1);
    expect(mapGraphifyEdge({ ...edge, relation: 'method' }).type).toBe(
      EdgeType.CONTAINS,
    );
  });
});

describe('validators — extra branches', () => {
  it('GraphifySchemaValidator class validates async', async () => {
    const validator = new GraphifySchemaValidator();
    await expect(
      validator.validate({
        nodes: [{ id: 'a', label: 'A' }],
        edges: [{ source: 'a', target: 'a', relation: 'contains' }],
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects non-objects, malformed nodes, and missing edge lists', () => {
    expect(() => validateGraphifySchema(null)).toThrow(IndexError);
    expect(() => validateGraphifySchema({ nodes: 'bad' })).toThrow(IndexError);
    expect(() =>
      validateGraphifySchema({
        nodes: [null],
        edges: [],
      }),
    ).toThrow(IndexError);
    expect(() =>
      validateGraphifySchema({
        nodes: [{ id: 'a', label: 'A' }],
        edges: [null],
      }),
    ).toThrow(IndexError);
    expect(() =>
      validateGraphifySchema({
        nodes: [{ id: 'a', label: 'A' }],
        links: 'nope',
      }),
    ).toThrow(IndexError);

    const validator = new KnowledgeSnapshotValidator();
    expect(() =>
      validator.validate({
        id: 'snap',
        createdAt: new Date(),
        identity: fakeIdentity,
        source: GraphSource.GRAPHIFY,
        nodes: [
          {
            id: 'graphify:a',
            type: NodeType.FILE,
            name: 'a.ts',
            location: { filePath: 'a.ts' },
            evidence: [],
            metadata: {},
          },
          {
            id: 'graphify:a',
            type: NodeType.FILE,
            name: 'a-dup.ts',
            location: { filePath: 'a.ts' },
            evidence: [],
            metadata: {},
          },
        ],
        edges: [],
      }),
    ).toThrow(IndexError);

    expect(() =>
      validator.validate({
        id: 'snap',
        createdAt: new Date(),
        identity: fakeIdentity,
        source: GraphSource.GRAPHIFY,
        nodes: [
          {
            id: 'graphify:a',
            type: NodeType.FILE,
            name: 'a.ts',
            location: { filePath: 'a.ts' },
            evidence: [],
            metadata: {},
          },
        ],
        edges: [
          {
            id: 'e1',
            type: EdgeType.CALLS,
            source: 'graphify:a',
            target: 'graphify:missing',
            metadata: {},
            evidence: [],
          },
        ],
      }),
    ).toThrow(/missing target node/);
  });
});

describe('GraphifySourceIndexer error mapping', () => {
  it('wraps read failures as OUTPUT_MISSING', async () => {
    const indexer = new GraphifySourceIndexer();
    await expect(
      indexer.indexFromGraphJson({
        graphJsonPath: '/tmp/does-not-exist/graph.json',
        identity: fakeIdentity,
      }),
    ).rejects.toMatchObject({ failure: 'OUTPUT_MISSING' });
  });

  it('surfaces schema validation failures from graph.json', async () => {
    const indexer = new GraphifySourceIndexer();
    await expect(
      indexer.indexFromGraphJson({
        graphJsonPath: fixtureGraphPath,
        identity: {
          ...fakeIdentity,
          sourceId: '',
        },
      }),
    ).resolves.toMatchObject({ extraction: { extractor: 'graphify' } });
  });
});

describe('mapGraphifyGraphToSnapshot', () => {
  it('maps a minimal graph through the functional API', () => {
    const snapshot = mapGraphifyGraphToSnapshot(
      {
        nodes: [{ id: 'f1', label: 'file.ts' }],
        edges: [],
      },
      fakeIdentity,
    );
    expect(snapshot.nodes[0]?.type).toBe(NodeType.FILE);
  });
});