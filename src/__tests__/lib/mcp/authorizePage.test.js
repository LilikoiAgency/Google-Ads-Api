import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ redirect: vi.fn((to) => { throw Object.assign(new Error('redirect'), { to }); }) }));
vi.mock('@/lib/routeAuth', () => ({ getAllowedSession: vi.fn() }));

const { getAllowedSession } = await import('@/lib/routeAuth');
const { createClientId } = await import('@/lib/mcp/oauth');
const { default: AuthorizePage } = await import('@/app/connect/authorize/page.jsx');
const { safeCallbackUrl } = await import('@/lib/callbackUrl');

const target = (promise) => promise.then(() => null, (e) => e.to);

beforeEach(() => {
  vi.stubEnv('NEXTAUTH_URL', 'https://app.test');
  vi.stubEnv('MCP_JWT_SECRET', 'test-secret-that-is-at-least-32-chars');
});
afterEach(() => vi.unstubAllEnvs());

it('keeps every parameter through sign-in', async () => {
  getAllowedSession.mockResolvedValue({ email: '', error: 'Unauthorized' });
  const redirectUri = 'http://localhost:3118/callback';
  const params = {
    client_id: await createClientId([redirectUri]), redirect_uri: redirectUri, response_type: 'code',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 'a b&c=+',
  };
  const to = new URL(await target(AuthorizePage({ searchParams: params })), 'https://app.test');
  expect(to.pathname).toBe('/');
  const back = new URL(to.searchParams.get('callbackUrl'), 'https://app.test');
  expect(back.pathname).toBe('/connect/authorize');
  expect(Object.fromEntries(back.searchParams)).toEqual(params);
});

it.each([
  ['/connect/authorize?a=1', '/connect/authorize?a=1'],
  ['//evil.com', '/dashboard'],
  ['/\\evil.com', '/dashboard'],
  ['https://evil.com', '/dashboard'],
  [undefined, '/dashboard'],
])('after sign-in, %s goes to %s', (value, expected) => {
  expect(safeCallbackUrl(value)).toBe(expected);
});
