import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/routeAuth', () => ({ getAllowedSession: vi.fn() }));
vi.mock('@/lib/mcp/oauthStore', () => ({ issueCode: vi.fn(async () => 'code-1') }));

const { getAllowedSession } = await import('@/lib/routeAuth');
const { issueCode } = await import('@/lib/mcp/oauthStore');
const { createTicket } = await import('@/lib/mcp/oauth');
const { POST } = await import('@/app/api/mcp-oauth/approve/route.js');

const email = 'a@lilikoiagency.com';
const request = { clientId: 'client-1', redirectUri: 'http://localhost:3118/callback', codeChallenge: 'abc', state: 'a b&c=+' };
const submit = (ticket) => POST(new Request('https://app.test/x', { method: 'POST', body: new URLSearchParams({ ticket }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXTAUTH_URL', 'https://app.test');
  vi.stubEnv('MCP_JWT_SECRET', 'test-secret-that-is-at-least-32-chars');
  getAllowedSession.mockResolvedValue({ session: { signedInAt: Date.now() }, email, status: 200, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it('sends the code back', async () => {
  const res = await submit(await createTicket({ email, request }));
  expect(res.status).toBe(303);
  const target = new URL(res.headers.get('location'));
  expect(target.origin + target.pathname).toBe(request.redirectUri);
  expect(Object.fromEntries(target.searchParams)).toEqual({ code: 'code-1', state: 'a b&c=+', iss: 'https://app.test' });
  expect(issueCode).toHaveBeenCalledWith({ email, clientId: 'client-1', redirectUri: request.redirectUri, codeChallenge: 'abc' });
});
it('leaves state out when none was sent', async () => {
  const res = await submit(await createTicket({ email, request: { ...request, state: undefined } }));
  expect(new URL(res.headers.get('location')).searchParams.has('state')).toBe(false);
});
it('refuses another person\'s ticket', async () => {
  expect((await submit(await createTicket({ email: 'b@lilikoiagency.com', request }))).status).toBe(403);
  expect(issueCode).not.toHaveBeenCalled();
});
it('needs a session', async () => {
  getAllowedSession.mockResolvedValue({ email: '', status: 401, error: 'Unauthorized' });
  expect((await submit(await createTicket({ email, request }))).status).toBe(401);
});
it.each([undefined, Date.now() - 11 * 60 * 1000])('needs a recent sign-in, not one from %s', async (signedInAt) => {
  getAllowedSession.mockResolvedValue({ session: { signedInAt }, email, status: 200, error: null });
  expect((await submit(await createTicket({ email, request }))).status).toBe(401);
  expect(issueCode).not.toHaveBeenCalled();
});
it('refuses an invalid ticket', async () => {
  expect((await submit('junk')).status).toBe(400);
});
