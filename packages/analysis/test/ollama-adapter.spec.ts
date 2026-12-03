import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LanguageModelError,
  LanguageModelTimeoutError,
} from '../src/specialist/language-model.js';
import { OllamaAdapter } from '../src/specialist/ollama-adapter.js';

const baseRequest = {
  system: 'You are helpful.',
  prompt: 'Say hello',
  timeoutMs: 30_000,
};

describe('OllamaAdapter', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('uses built-in defaults when options and env are unset', () => {
    delete process.env.CORELIVE_OLLAMA_HOST;
    delete process.env.CORELIVE_MODEL;
    const adapter = new OllamaAdapter();
    expect((adapter as unknown as { host: string }).host).toBe(
      'http://127.0.0.1:11434',
    );
    expect((adapter as unknown as { model: string }).model).toBe('llama3.2');
  });

  it('strips trailing slash from host and uses defaults', () => {
    const adapter = new OllamaAdapter({ host: 'http://localhost:11434/' });
    expect((adapter as unknown as { host: string }).host).toBe(
      'http://localhost:11434',
    );
  });

  it('reads host and model from environment', () => {
    process.env.CORELIVE_OLLAMA_HOST = 'http://env-host:9999/';
    process.env.CORELIVE_MODEL = 'env-model';
    const adapter = new OllamaAdapter();
    expect((adapter as unknown as { host: string }).host).toBe(
      'http://env-host:9999',
    );
    expect((adapter as unknown as { model: string }).model).toBe('env-model');
  });

  it('returns a successful completion with token counts', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        message: { content: '{"ok":true}' },
        model: 'remote-model',
        prompt_eval_count: 12,
        eval_count: 34,
      }),
    });

    const adapter = new OllamaAdapter({ host: 'http://test', model: 'm1' });
    const result = await adapter.complete(baseRequest);

    expect(result.text).toBe('{"ok":true}');
    expect(result.model).toBe('remote-model');
    expect(result.promptTokens).toBe(12);
    expect(result.completionTokens).toBe(34);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    expect(fetch).toHaveBeenCalledWith(
      'http://test/api/chat',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"model":"m1"'),
      }),
    );
  });

  it('forwards CORELIVE_OLLAMA_TEMPERATURE into the request body', async () => {
    process.env.CORELIVE_OLLAMA_TEMPERATURE = '0.2';
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message: { content: '{"ok":true}' } }),
    });

    const adapter = new OllamaAdapter({ host: 'http://test', model: 'm1' });
    await adapter.complete(baseRequest);

    const body = JSON.parse(
      (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string,
    );
    expect(body.options).toEqual({ temperature: 0.2 });
  });

  it('falls back to adapter model when response omits model', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message: { content: 'hello' } }),
    });

    const adapter = new OllamaAdapter({ model: 'fallback-model' });
    const result = await adapter.complete(baseRequest);
    expect(result.model).toBe('fallback-model');
    expect(result.promptTokens).toBeUndefined();
    expect(result.completionTokens).toBeUndefined();
  });

  it('throws LanguageModelError on non-OK HTTP', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Unavailable',
    });

    const adapter = new OllamaAdapter();
    await expect(adapter.complete(baseRequest)).rejects.toBeInstanceOf(
      LanguageModelError,
    );
    await expect(adapter.complete(baseRequest)).rejects.toThrow(
      /Ollama HTTP 503/,
    );
  });

  it('throws LanguageModelError on empty content', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message: { content: '   ' } }),
    });

    const adapter = new OllamaAdapter();
    await expect(adapter.complete(baseRequest)).rejects.toThrow(
      /empty content/,
    );
  });

  it('throws LanguageModelTimeoutError on abort', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    globalThis.fetch = vi.fn().mockRejectedValue(abortError);

    const adapter = new OllamaAdapter();
    await expect(
      adapter.complete({ ...baseRequest, timeoutMs: 5 }),
    ).rejects.toBeInstanceOf(LanguageModelTimeoutError);
  });

  it('wraps generic fetch failures as LanguageModelError', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down'));

    const adapter = new OllamaAdapter();
    await expect(adapter.complete(baseRequest)).rejects.toThrow(/network down/);
  });

  it('wraps non-Error rejections as LanguageModelError', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue('weird failure');

    const adapter = new OllamaAdapter();
    await expect(adapter.complete(baseRequest)).rejects.toThrow(/weird failure/);
  });
});