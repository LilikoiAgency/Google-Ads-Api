import { getOAuthConfig, isRecentSignIn, readTicket } from '@/lib/mcp/oauth';
import { issueCode } from '@/lib/mcp/oauthStore';
import { getAllowedSession } from '@/lib/routeAuth';

export const dynamic = 'force-dynamic';

const refuse = (message, status) => new Response(message, { status });

export async function POST(request) {
  const { session, email, error } = await getAllowedSession();
  if (error || !isRecentSignIn(session)) return refuse('Please sign in and try connecting again.', 401);

  const form = await request.formData().catch(() => null);
  const ticket = await readTicket(form?.get('ticket'));
  if (!ticket) return refuse('This page expired. Please try connecting again.', 400);
  if (ticket.email !== email) return refuse('You are signed in as someone else. Please try connecting again.', 403);

  const { clientId, redirectUri, codeChallenge, state } = ticket.request;
  const target = new URL(redirectUri);
  target.searchParams.set('code', await issueCode({ email, clientId, redirectUri, codeChallenge }));
  if (state !== undefined) target.searchParams.set('state', state);
  target.searchParams.set('iss', getOAuthConfig().issuer);
  return new Response(null, { status: 303, headers: { Location: target.toString(), 'Cache-Control': 'no-store' } });
}
