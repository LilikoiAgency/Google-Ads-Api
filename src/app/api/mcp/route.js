import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { SCOPE, getOAuthConfig, verifyAccessToken } from '@/lib/mcp/oauth';
import { createMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  const user = await verifyAccessToken(token);
  if (!user) {
    const metadata = `${getOAuthConfig().issuer}/.well-known/oauth-protected-resource/api/mcp`;
    return Response.json({ error: 'unauthorized' }, {
      status: 401,
      headers: { 'WWW-Authenticate': `Bearer resource_metadata="${metadata}", scope="${SCOPE}"` },
    });
  }

  // Stateless: each request gets its own server, so any serverless instance can answer.
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await createMcpServer(user).connect(transport);
  return transport.handleRequest(request);
}

const notAllowed = async () => new Response(null, { status: 405, headers: { Allow: 'POST' } });
export { notAllowed as GET, notAllowed as DELETE };
