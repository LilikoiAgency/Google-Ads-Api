import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClientId, parseAuthorizeRequest } from '@/lib/mcp/oauth';

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
let valid;

beforeEach(async () => {
  vi.stubEnv('NEXTAUTH_URL', 'https://app.test');
  vi.stubEnv('MCP_JWT_SECRET', 'test-secret-that-is-at-least-32-chars');
  valid = {
    client_id: await createClientId([CLAUDE]), redirect_uri: CLAUDE, response_type: 'code',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256',
    state: 'a b&c=+', resource: 'https://app.test/api/mcp',
  };
});
afterEach(() => vi.unstubAllEnvs());

it('returns a valid request unchanged', async () => {
  expect(await parseAuthorizeRequest(valid)).toEqual({ ok: true, request: {
    clientId: valid.client_id, redirectUri: CLAUDE, codeChallenge: valid.code_challenge, state: 'a b&c=+',
  } });
});

it.each([
  ['unreadable client', { client_id: 'nope' }],
  ['unregistered redirect', { redirect_uri: 'http://localhost/callback' }],
  ['wrong response type', { response_type: 'token' }],
  ['missing challenge', { code_challenge: undefined }],
  ['malformed challenge', { code_challenge: 'short' }],
  ['plain challenge', { code_challenge_method: 'plain' }],
  ['other resource', { resource: 'https://other.test/api/mcp' }],
  ['repeated value', { redirect_uri: [CLAUDE, CLAUDE] }],
])('refuses %s', async (_name, change) => {
  expect(await parseAuthorizeRequest({ ...valid, ...change })).toEqual({ ok: false, message: expect.any(String) });
});
