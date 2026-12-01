#!/usr/bin/env node
/**
 * Minimal Graphify stand-in for runner lifecycle tests.
 * Modes via GRAPHIFY_FAKE_MODE:
 * sleep | flood | ok | ok-graph | extract-fail | version-fail | version-empty | incompatible | big-graph
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const mode = process.env.GRAPHIFY_FAKE_MODE ?? 'ok';
const args = process.argv.slice(2);

function outputDirectoryFromArgv() {
  const outIndex = args.indexOf('--out');
  if (outIndex >= 0 && args[outIndex + 1]) {
    return args[outIndex + 1];
  }
  return process.cwd();
}

if (args.includes('--version') || args[0] === '--version') {
  if (mode === 'version-fail') {
    process.exit(1);
  }
  if (mode === 'version-empty') {
    process.stdout.write('\n');
    process.exit(0);
  }
  if (mode === 'incompatible') {
    process.stdout.write('graphify 0.10.0\n');
    process.exit(0);
  }
  process.stdout.write('graphify 0.9.16\n');
  process.exit(0);
}

if (mode === 'sleep') {
  setInterval(() => {}, 1 << 30);
} else if (mode === 'flood') {
  const chunk = Buffer.alloc(64 * 1024, 0x61);
  for (let i = 0; i < 200; i += 1) {
    process.stdout.write(chunk);
  }
  process.exit(0);
} else if (mode === 'extract-fail') {
  process.exit(2);
} else if (mode === 'ok-graph' || mode === 'big-graph') {
  const out = outputDirectoryFromArgv();
  const graphPath = join(out, 'graphify-out', 'graph.json');
  mkdirSync(dirname(graphPath), { recursive: true });
  const payload = {
    nodes: [{ id: 'a', label: 'A.ts' }],
    edges: [],
  };
  if (mode === 'big-graph') {
    payload.nodes.push({
      id: 'padding',
      label: 'padding.ts',
      padding: 'x'.repeat(1024),
    });
  }
  writeFileSync(graphPath, JSON.stringify(payload));
  process.exit(0);
} else {
  process.exit(0);
}
