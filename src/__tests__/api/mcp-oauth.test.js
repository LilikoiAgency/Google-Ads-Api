import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/mcp/oauthStore', () => ({
  consumeCode: vi.fn(), consumeRefreshToken: vi.fn(), issueRefreshToken: vi.fn(async () => 'refresh-new'),
}));

const { consumeCode, consumeRefreshToken, issueRefreshToken } = await import('@/lib/mcp/oauthStore');
const { createClientId, verifyAccessToken } = await import('@/lib/mcp/oauth');
const { GET: getResource } = await import('@/app/.well-known/oauth-protected-resource/api/mcp/route.js');
const { GET: getServer } = await import('@/app/.well-known/oauth-authorization-server/route.js');
const { POST: register } = await import('@/app/api/mcp-oauth/register/route.js');
const { POST: token } = await import('@/app/api/mcp-oauth/token/route.js');

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

const postJson = (body) => register(new Request('https://app.test/x', { method: 'POST', body: JSON.stringify(body) }));
const postForm = (body) => token(new Request('https://app.test/x', { method: 'POST', body: new URLSearchParams(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  consumeCode.mockResolvedValue(null);
  consumeRefreshToken.mockResolvedValue(null);
  vi.stubEnv('NEXTAUTH_URL', 'https://app.test');
  vi.stubEnv('MCP_JWT_SECRET', 'test-secret-that-is-at-least-32-chars');
});
afterEach(() => vi.unstubAllEnvs());

it('describes the resource', async () => {
  expect(await (await getResource()).json()).toEqual({
    resource: 'https://app.test/api/mcp', authorization_servers: ['https://app.test'],
    bearer_methods_supported: ['header'], scopes_supported: ['google_ads.read'],
  });
});

it('describes the sign-in server', async () => {
  expect(await (await getServer()).json()).toEqual({
    issuer: 'https://app.test',
    authorization_endpoint: 'https://app.test/connect/authorize',
    token_endpoint: 'https://app.test/api/mcp-oauth/token',
    registration_endpoint: 'https://app.test/api/mcp-oauth/register',
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['google_ads.read'], authorization_response_iss_parameter_supported: true,
  });
});

describe('register', () => {
  it('accepts Claude', async () => {
    const res = await postJson({ client_name: 'Claude', redirect_uris: [CLAUDE] });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      client_id: expect.any(String), redirect_uris: [CLAUDE], token_endpoint_auth_method: 'none',
    });
  });
  it('logs the address it refused, without its query, so a new AI app can be diagnosed', async () => {
    await postJson({ redirect_uris: ['https://grok.com/new-path?code=secret'] });
    expect(console.warn).toHaveBeenCalledWith('[mcp-oauth] refused redirect address:', 'https://grok.com/new-path');
  });
  it.each([
    [{ redirect_uris: [CLAUDE, 'https://evil.com/cb'] }], [{ redirect_uris: [] }], [{}], [null], [{ redirect_uris: CLAUDE }],
    [{ redirect_uris: Array(11).fill(CLAUDE) }],
  ])('refuses %j', async (body) => {
    const res = await postJson(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_redirect_uri');
  });
});

describe('token', () => {
  let clientId;
  beforeEach(async () => { clientId = await createClientId([CLAUDE]); });

  const grant = { email: 'a@lilikoiagency.com', redirectUri: CLAUDE, codeChallenge: CHALLENGE };
  const form = (clientId, extra) => ({
    grant_type: 'authorization_code', code: 'code-1', client_id: clientId, redirect_uri: CLAUDE, code_verifier: VERIFIER, ...extra,
  });

  it('exchanges a valid code', async () => {
    consumeCode.mockResolvedValue({ ...grant, clientId });
    const res = await postForm(form(clientId, { resource: 'https://app.test/api/mcp' }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body).toMatchObject({ refresh_token: 'refresh-new', token_type: 'Bearer', expires_in: 3600 });
    expect(await verifyAccessToken(body.access_token)).toEqual({ email: grant.email });
    expect(consumeCode).toHaveBeenCalledWith('code-1');
  });

  it('refuses a used code', async () => {
    const res = await postForm(form(clientId));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it.each([
    ['verifier', { code_verifier: 'wrong' }],
    ['missing verifier', { code_verifier: '' }],
        ['redirect', { redirect_uri: 'http://localhost/callback' }],
  ])('refuses a wrong %s', async (_name, extra) => {
    consumeCode.mockResolvedValue({ ...grant, clientId });
    const res = await postForm(form(clientId, extra));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_grant');
    expect(issueRefreshToken).not.toHaveBeenCalled();
  });

  it("refuses another client's code", async () => {
    consumeCode.mockResolvedValue({ ...grant, clientId });
    const res = await postForm(form(await createClientId([CLAUDE])));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it('refuses another resource before using up the code', async () => {
    const res = await postForm(form(clientId, { resource: 'https://other.test/api/mcp' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_target');
    expect(consumeCode).not.toHaveBeenCalled();
  });

  it('renews without extending the sign-in', async () => {
    const signInExpiresAt = new Date('2027-01-10T00:00:00Z');
    const session = { email: grant.email, clientId, signInExpiresAt };
    consumeRefreshToken.mockResolvedValue(session);
    const res = await postForm({ grant_type: 'refresh_token', refresh_token: 'old', client_id: clientId });
    expect(res.status).toBe(200);
    expect((await res.json()).refresh_token).toBe('refresh-new');
    expect(consumeRefreshToken).toHaveBeenCalledWith('old', clientId);
    expect(issueRefreshToken).toHaveBeenCalledWith(session);
  });

  it('refuses a used refresh token', async () => {
    const res = await postForm({ grant_type: 'refresh_token', refresh_token: 'old', client_id: clientId });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it('cuts everyone off when the secret changes', async () => {
    consumeRefreshToken.mockResolvedValue({ email: grant.email, clientId, signInExpiresAt: new Date() });
    vi.stubEnv('MCP_JWT_SECRET', 'a-new-secret-that-is-at-least-32-chars');
    const res = await postForm({ grant_type: 'refresh_token', refresh_token: 'old', client_id: clientId });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('invalid_client');
    expect(consumeRefreshToken).not.toHaveBeenCalled();
  });

  it('refuses other grant types', async () => {
    const res = await postForm({ grant_type: 'password', client_id: clientId });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('unsupported_grant_type');
  });

  it('does not leak internal errors', async () => {
    consumeCode.mockRejectedValue(new Error('mongodb://secret'));
    const res = await postForm(form(clientId));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'server_error' });
  });
});
