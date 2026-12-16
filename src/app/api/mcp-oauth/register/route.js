import { createClientId, isAllowedRedirectUri } from '@/lib/mcp/oauth';

export const dynamic = 'force-dynamic';

const MAX_REDIRECT_URIS = 10;

function logRefused(redirectUris) {
  const refused = Array.isArray(redirectUris) && redirectUris.find((uri) => !isAllowedRedirectUri(uri));
  if (typeof refused !== 'string' || !URL.canParse(refused)) return;
  const { protocol, host, pathname } = new URL(refused);
  console.warn('[mcp-oauth] refused redirect address:', `${protocol}//${host}${pathname}`.slice(0, 200));
}

export async function POST(request) {
  const body = await request.json().catch(() => null);
  const redirectUris = body?.redirect_uris;
  const valid = Array.isArray(redirectUris) && redirectUris.length > 0
    && redirectUris.length <= MAX_REDIRECT_URIS && redirectUris.every(isAllowedRedirectUri);
  if (!valid) {
    logRefused(redirectUris);
    return Response.json(
      { error: 'invalid_redirect_uri', error_description: 'This app only connects to approved AI clients.' },
      { status: 400 },
    );
  }

  return Response.json({
    client_id: await createClientId(redirectUris),
    redirect_uris: redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}
