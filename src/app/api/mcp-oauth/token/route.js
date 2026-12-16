import { ACCESS_TOKEN_SECONDS, SCOPE, createAccessToken, getOAuthConfig, readClientId, verifyPkce } from '@/lib/mcp/oauth';
import { consumeCode, consumeRefreshToken, issueRefreshToken } from '@/lib/mcp/oauthStore';

export const dynamic = 'force-dynamic';

const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const refuse = (error, status = 400) => reply({ error }, status);

async function grantTokens(session) {
  return reply({
    access_token: await createAccessToken(session.email),
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_SECONDS,
    refresh_token: await issueRefreshToken(session),
    scope: SCOPE,
  });
}

export async function POST(request) {
  const form = await request.formData().catch(() => null);
  if (!form) return refuse('invalid_request');
  const param = (name) => form.get(name) || '';

  try {
    const resource = param('resource');
    if (resource && resource !== getOAuthConfig().resource) return refuse('invalid_target');

    // Client IDs are signed, so changing MCP_JWT_SECRET ends every existing connection.
    if (!(await readClientId(param('client_id')))) return refuse('invalid_client', 401);

    if (param('grant_type') === 'authorization_code') {
      const grant = await consumeCode(param('code'));
      const valid = grant
        && grant.clientId === param('client_id')
        && grant.redirectUri === param('redirect_uri')
        && verifyPkce(param('code_verifier'), grant.codeChallenge);
      return valid ? await grantTokens({ email: grant.email, clientId: grant.clientId }) : refuse('invalid_grant');
    }

    if (param('grant_type') === 'refresh_token') {
      const session = await consumeRefreshToken(param('refresh_token'), param('client_id'));
      return session ? await grantTokens(session) : refuse('invalid_grant');
    }

    return refuse('unsupported_grant_type');
  } catch (err) {
    console.error('[mcp-oauth] token request failed:', err?.message || err);
    return reply({ error: 'server_error' }, 500);
  }
}
