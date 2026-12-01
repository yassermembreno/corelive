import { describe, expect, it, vi } from 'vitest';

import {
  consoleAnalysisLogger,
  silentAnalysisLogger,
} from '../src/logging.js';

describe('analysis logging', () => {
  it('logs structured JSON to stderr', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleAnalysisLogger.log({
      operation: 'explain',
      latencyMs: 12,
      result: 'ok',
      model: 'test-model',
    });
    expect(spy).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(String(spy.mock.calls[0]?.[0]));
    expect(payload.scope).toBe('corelive.analysis');
    expect(payload.operation).toBe('explain');
    expect(payload.model).toBe('test-model');
    spy.mockRestore();
  });

  it('silent logger is a no-op', () => {
    expect(() =>
      silentAnalysisLogger.log({
        operation: 'impact',
        latencyMs: 0,
        result: 'skipped',
      }),
    ).not.toThrow();
  });
});