import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script
import { scanText } from '../../scripts/check-credentials.mjs';

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'supabase' })}.${'x'.repeat(30)}`;

describe('credential scanner (synthetic values only)', () => {
  it('flags secret keys, private keys and service_role JWTs', () => {
    expect(scanText(`k="sb_secret_${'A'.repeat(30)}"`).secretKeys).toBe(1);
    expect(scanText('-----BEGIN PRIVATE KEY-----').privateKeys).toBe(1);
    expect(scanText(`t="${jwt('service_role')}"`).serviceRoleJwts).toBe(1);
  });
  it('allows publishable keys, anon JWTs and library strings', () => {
    const t = `sb_publishable_${'B'.repeat(31)} ${jwt('anon')} "service_role" "Forbidden use of secret API key in browser" sb_secret_`;
    expect(scanText(t)).toEqual({ secretKeys: 0, privateKeys: 0, serviceRoleJwts: 0 });
  });
});
