import { describe, expect, it } from 'vitest';

import { normalizeRepositoryUri } from '../src/source-identity/normalize-repository-uri.js';

describe('normalizeRepositoryUri', () => {
  it('normalizes https remotes', () => {
    expect(
      normalizeRepositoryUri('https://github.com/org/repo.git/'),
    ).toBe('github.com/org/repo');
  });

  it('strips credentials from https URLs', () => {
    expect(
      normalizeRepositoryUri('https://user:token@github.com/org/repo.git'),
    ).toBe('github.com/org/repo');
  });

  it('normalizes git@ ssh remotes', () => {
    expect(normalizeRepositoryUri('git@github.com:org/repo.git')).toBe(
      'github.com/org/repo',
    );
  });

  it('leaves unmatched git@ forms after basic cleanup', () => {
    expect(normalizeRepositoryUri('git@broken')).toBe('git@broken');
  });

  it('handles non-URL remotes without throwing', () => {
    expect(normalizeRepositoryUri('../local-mirror')).toBe('../local-mirror');
  });

  it('normalizes backslashes and casing', () => {
    expect(normalizeRepositoryUri('HTTPS://GitHub.COM/Org\\Repo.GIT')).toBe(
      'github.com/org/repo',
    );
  });
});