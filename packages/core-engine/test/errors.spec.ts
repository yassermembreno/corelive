import { describe, expect, it } from 'vitest';

import { IndexError } from '../src/errors/index-error.js';
import {
  UniqueViolationError,
  isUniqueViolation,
} from '../src/errors/unique-violation-error.js';

describe('IndexError', () => {
  it('uses the failure as the default message', () => {
    const error = new IndexError('SOURCE_NOT_FOUND', 'identity');
    expect(error.name).toBe('IndexError');
    expect(error.message).toBe('SOURCE_NOT_FOUND');
    expect(error.failure).toBe('SOURCE_NOT_FOUND');
    expect(error.stage).toBe('identity');
  });

  it('accepts a custom message and cause', () => {
    const cause = new Error('root');
    const error = new IndexError(
      'PERSISTENCE_FAILED',
      'persist',
      'save failed',
      { cause },
    );
    expect(error.message).toBe('save failed');
    expect(error.cause).toBe(cause);
  });
});

describe('UniqueViolationError', () => {
  it('uses the default message', () => {
    const error = new UniqueViolationError();
    expect(error.name).toBe('UniqueViolationError');
    expect(error.message).toBe('UNIQUE constraint violated');
  });

  it('accepts a custom message and cause', () => {
    const cause = new Error('sqlite');
    const error = new UniqueViolationError('duplicate row', { cause });
    expect(error.message).toBe('duplicate row');
    expect(error.cause).toBe(cause);
  });
});

describe('isUniqueViolation', () => {
  it('detects UniqueViolationError instances', () => {
    expect(isUniqueViolation(new UniqueViolationError())).toBe(true);
  });

  it('detects SQLITE_CONSTRAINT_UNIQUE errno codes', () => {
    const error = new Error('constraint') as NodeJS.ErrnoException;
    error.code = 'SQLITE_CONSTRAINT_UNIQUE';
    expect(isUniqueViolation(error)).toBe(true);
  });

  it('detects UNIQUE constraint failed messages', () => {
    expect(
      isUniqueViolation(new Error('SQLITE_ERROR: UNIQUE constraint failed')),
    ).toBe(true);
  });

  it('returns false for unrelated errors', () => {
    expect(isUniqueViolation(new Error('other'))).toBe(false);
    expect(isUniqueViolation('string')).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});