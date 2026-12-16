import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';
import {
  createAccessToken, createClientId, createTicket, getOAuthConfig, isAllowedRedirectUri,
  readClientId, readTicket, redirectUriMatches, verifyAccessToken, verifyPkce,
} from '@/lib/mcp/oauth';

const SECRET = 'test-secret-that-is-at-least-32-chars';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

beforeEach(() => {
  vi.stubEnv('NEXTAUTH_URL', 'https://app.test/');
  vi.stubEnv('MCP_JWT_SECRET', SECRET);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('getOAuthConfig', () => {
  it('builds addresses without a double slash', () => {
    expect(getOAuthConfig()).toMatchObject({ issuer: 'https://app.test', resource: 'https://app.test/api/mcp' });
  });
  it.each(['', 'too-short'])('rejects secret "%s"', (secret) => {
    vi.stubEnv('MCP_JWT_SECRET', secret);
    expect(() => getOAuthConfig()).toThrow(/MCP_JWT_SECRET/);
  });
  it('always uses the dashboard address in production', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('NEXTAUTH_URL', 'https://old-address.vercel.app');
    expect(getOAuthConfig()).toMatchObject({
      issuer: 'https://dashboard.lilikoiagency.com',
      resource: 'https://dashboard.lilikoiagency.com/api/mcp',
    });
  });
  it('needs the app address', () => {
    vi.stubEnv('NEXTAUTH_URL', '');
    expect(() => getOAuthConfig()).toThrow(/NEXTAUTH_URL/);
  });
});

describe('redirect addresses', () => {
  it.each([
    [CLAUDE, true],
    ['https://chatgpt.com/connector_platform_oauth_redirect', true],
    ['https://grok.com/connectors-oauth-exchange-code/', true],
    ['https://chatgpt.com/other', false],
    ['https://chatgpt.com.evil.com/connector_platform_oauth_redirect', false],
    ['https://grok.com/connectors-oauth-exchange-code/../other', false],
    ['https://evil.grok.com/connectors-oauth-exchange-code/', false],
    ['http://localhost:3118/callback', true],
    ['http://localhost/callback', true],
    ['http://127.0.0.1:5000/callback', true],
    ['https://claude.ai.evil.com/api/mcp/auth_callback', false],
    ['https://claude.ai/api/mcp/auth_callback?x=1', false],
    ['http://localhost:3118/other', false],
    ['http://localhost:3118/callback?x=1', false],
    ['http://localhost:3118/callback#x', false],
    ['http://user@localhost:3118/callback', false],
    ['http://localhost.evil.com/callback', false],
    ['https://localhost:3118/callback', false],
    ['javascript:alert(1)', false],
    [undefined, false],
  ])('%s -> %s', (uri, ok) => expect(isAllowedRedirectUri(uri)).toBe(ok));

  it('ignores only the loopback port', () => {
    expect(redirectUriMatches(['http://localhost/callback'], 'http://localhost:4000/callback')).toBe(true);
    expect(redirectUriMatches(['http://localhost/callback'], 'http://127.0.0.1:4000/callback')).toBe(false);
    expect(redirectUriMatches(['http://localhost/callback'], CLAUDE)).toBe(false);
    expect(redirectUriMatches([CLAUDE], CLAUDE)).toBe(true);
  });
});

it('checks the RFC 7636 example', () => {
  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  expect(verifyPkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', challenge)).toBe(true);
  expect(verifyPkce('wrong', challenge)).toBe(false);
  expect(verifyPkce(undefined, challenge)).toBe(false);
});

describe('tokens', () => {
  it('round-trips client IDs, each unique', async () => {
    const a = await createClientId([CLAUDE]);
    expect(await readClientId(a)).toEqual({ redirectUris: [CLAUDE] });
    expect(await createClientId([CLAUDE])).not.toBe(a);
    expect(await readClientId('nonsense')).toBeNull();
  });

  it('expires consent tickets after 10 minutes', async () => {
    vi.useFakeTimers();
    const ticket = await createTicket({ email: 'a@lilikoiagency.com', state: 'x' });
    expect(await readTicket(ticket)).toMatchObject({ email: 'a@lilikoiagency.com', state: 'x' });
    vi.advanceTimersByTime(10 * 60 * 1000 + 1000);
    expect(await readTicket(ticket)).toBeNull();
  });

  it('keeps token types separate', async () => {
    const access = await createAccessToken('a@lilikoiagency.com');
    const ticket = await createTicket({ email: 'a@lilikoiagency.com' });
    expect(await verifyAccessToken(access)).toEqual({ email: 'a@lilikoiagency.com' });
    expect(await verifyAccessToken(ticket)).toBeNull();
    expect(await readTicket(access)).toBeNull();
    expect(await readClientId(ticket)).toBeNull();
  });

  it('rejects other domains, junk and nothing', async () => {
    expect(await verifyAccessToken(await createAccessToken('x@gmail.com'))).toBeNull();
    expect(await verifyAccessToken('junk')).toBeNull();
    expect(await verifyAccessToken(undefined)).toBeNull();
  });

  it('expires access tokens after an hour', async () => {
    vi.useFakeTimers();
    const token = await createAccessToken('a@lilikoiagency.com');
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000);
    expect(await verifyAccessToken(token)).toBeNull();
  });

  it('rejects another audience', async () => {
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
      .setIssuer('https://app.test').setAudience('https://other.test/api/mcp').setSubject('a@lilikoiagency.com')
      .setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    expect(await verifyAccessToken(token)).toBeNull();
  });
});
