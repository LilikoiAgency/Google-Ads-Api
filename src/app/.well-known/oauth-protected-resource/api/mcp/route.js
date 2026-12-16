import { SCOPE, getOAuthConfig } from '@/lib/mcp/oauth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const { issuer, resource } = getOAuthConfig();
  return Response.json({
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
  });
}
