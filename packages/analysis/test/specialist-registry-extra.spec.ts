import { describe, expect, it } from 'vitest';

import { SpecialistRegistry, type Specialist } from '../src/reasoning/specialist-registry.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { resolveLimits } from '../src/contracts/limits.js';

const stubSpecialist = (id: string, capabilities: Specialist['capabilities']): Specialist => ({
  id,
  capabilities,
  canHandle: () => true,
  async execute() {
    throw new Error('not used');
  },
});

describe('SpecialistRegistry helpers', () => {
  const view = createReasoningContext({
    executionId: 'exec-reg',
    snapshotId: 'snap',
    observedFacts: {
      nodeId: 'n1',
      nodeName: 'alpha',
      relations: [],
      evidenceIds: [],
    },
    evidenceRegistry: [],
    budget: resolveLimits(),
  }).view();

  it('registers, lists, and looks up specialists', () => {
    const registry = new SpecialistRegistry();
    const dep = stubSpecialist('dependency', ['dependency']);
    const code = stubSpecialist('code', ['code', 'impact']);

    registry.register(dep);
    registry.register(code);

    expect(registry.has('dependency')).toBe(true);
    expect(registry.get('code')?.id).toBe('code');
    expect(registry.list()).toHaveLength(2);

    expect(() => registry.register(dep)).toThrow(/already registered/);

    const caps = registry.withCapabilities([
      'impact',
      'missing' as 'impact',
    ]);
    expect(caps.map((s) => s.id)).toEqual(['code']);

    const selected = registry.selectForTask(
      {
        taskId: 't1',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      view,
    );
    expect(selected.map((s) => s.id)).toEqual(['code']);
  });
});