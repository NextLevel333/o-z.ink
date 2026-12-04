interface AuthLikeError {
  message?: string;
  status?: number;
  code?: string;
  name?: string;
}

// Wrong email/password stays deliberately generic (no account enumeration); every other
// failure is reported accurately so a build or network problem is not mistaken for bad credentials.
export function signInErrorMessage(error: AuthLikeError): string {
  const code = error.code ?? '';
  const message = error.message ?? '';
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(message)) {
    return 'Sign-in failed. Check your email and password.';
  }
  if (/api[_ ]?key/i.test(code + ' ' + message) || error.status === 401 || error.status === 403) {
    return 'Sign-in is unavailable: this build has an invalid Supabase key. Credentials were not checked.';
  }
  if (error.status === 429 || /rate_limit/i.test(code)) {
    return 'Too many attempts. Wait a few minutes and try again.';
  }
  if (error.name === 'AuthRetryableFetchError' || error.status === 0 || /failed to fetch|network/i.test(message)) {
    return 'Could not reach the sign-in service. Check your connection and try again.';
  }
  return `Sign-in failed: ${message || 'unexpected error'}`;
}

// Supabase publishable keys are ~46 chars; a truncated key must never be shipped silently.
export const isPlausibleSupabaseKey = (key: string) =>
  key.startsWith('sb_publishable_') ? key.length >= 30 : key.split('.').length === 3;
