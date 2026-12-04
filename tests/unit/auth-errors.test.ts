import { describe, expect, it } from 'vitest';
import { isPlausibleSupabaseKey, signInErrorMessage } from '../../src/admin/auth-errors';

describe('signInErrorMessage', () => {
  it('keeps wrong credentials generic', () => {
    expect(signInErrorMessage({ code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' })).toMatch(/Check your email and password/);
  });
  it('does not report a bad API key as wrong credentials', () => {
    const m = signInErrorMessage({ code: 'invalid_api_key', status: 401, message: 'Invalid API key' });
    expect(m).toMatch(/invalid Supabase key/);
    expect(m).not.toMatch(/email and password/);
  });
  it('reports network and rate-limit failures accurately', () => {
    expect(signInErrorMessage({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' })).toMatch(/Could not reach/);
    expect(signInErrorMessage({ status: 429, message: 'x' })).toMatch(/Too many/);
  });
});

describe('isPlausibleSupabaseKey', () => {
  it('rejects the truncated prefix and accepts full keys', () => {
    expect(isPlausibleSupabaseKey('sb_publishable_')).toBe(false);
    expect(isPlausibleSupabaseKey('sb_publishable_' + 'a'.repeat(31))).toBe(true);
    expect(isPlausibleSupabaseKey('a.b.c')).toBe(true);
  });
});
