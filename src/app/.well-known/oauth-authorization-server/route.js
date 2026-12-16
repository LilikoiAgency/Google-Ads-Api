import { SCOPE, getOAuthConfig } from '@/lib/mcp/oauth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const { issuer } = getOAuthConfig();
  return Response.json({
    issuer,
    authorization_endpoint: `${issuer}/connect/authorize`,
    token_endpoint: `${issuer}/api/mcp-oauth/token`,
    registration_endpoint: `${issuer}/api/mcp-oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  });
}
