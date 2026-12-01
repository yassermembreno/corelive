import type { ReadonlySharedReasoningContext } from './types.js';
import type { AgentContribution } from './types.js';

export type Capability =
  | 'dependency'
  | 'code'
  | 'impact'
  | 'evidence_review'
  | 'query';

export type SpecialistTaskKind =
  | 'analyze_dependencies'
  | 'analyze_code'
  | 'analyze_impact'
  | 'review_evidence'
  | 'revise_finding'
  | 'query';

export type SpecialistTask = {
  taskId: string;
  kind: SpecialistTaskKind;
  /** Required capabilities (any match via canHandle). */
  requiredCapabilities: readonly Capability[];
  /** Finding id when revising. */
  targetFindingId?: string;
  feedback?: string;
  /** Dependencies that must complete before this task runs. */
  dependsOn: readonly string[];
};

export type Specialist = {
  readonly id: string;
  readonly capabilities: readonly Capability[];

  canHandle(
    request: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): boolean;

  execute(
    task: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): Promise<AgentContribution>;
};

export class SpecialistRegistry {
  private readonly byId = new Map<string, Specialist>();

  register(specialist: Specialist): void {
    if (this.byId.has(specialist.id)) {
      throw new Error(`Specialist already registered: ${specialist.id}`);
    }
    this.byId.set(specialist.id, specialist);
  }

  get(id: string): Specialist | undefined {
    return this.byId.get(id);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  list(): readonly Specialist[] {
    return [...this.byId.values()];
  }

  /** Specialists that declare at least one of the given capabilities. */
  withCapabilities(capabilities: readonly Capability[]): Specialist[] {
    const needed = new Set(capabilities);
    return this.list().filter((s) =>
      s.capabilities.some((c) => needed.has(c)),
    );
  }

  /**
   * Resolve handlers for a task without coupling to concrete class names.
   * Unknown specialist ids are never invoked.
   */
  selectForTask(
    task: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): Specialist[] {
    return this.withCapabilities(task.requiredCapabilities).filter((s) =>
      s.canHandle(task, context),
    );
  }
}
