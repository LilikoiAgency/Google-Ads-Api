// Sign-in rules for the MCP connector. Tokens made here only work at /api/mcp; they are never Google tokens.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { allowedEmailDomain } from '../auth';

export const SCOPE = 'google_ads.read';
export const ACCESS_TOKEN_SECONDS = 60 * 60;

// The address people connect to. NEXTAUTH_URL differs in production, and Search Console sign-in relies on it.
const PRODUCTION_ORIGIN = 'https://dashboard.lilikoiagency.com';

// Exact addresses only. A wildcard would let sign-in codes reach other pages on these sites.
const APP_CALLBACKS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  // Documented: developers.openai.com/apps-sdk/build/auth
  'https://chatgpt.com/connector_platform_oauth_redirect',
  // Not documented by xAI; taken from public connector reports. If Grok can't connect, look for
  // "refused redirect address" in the logs.
  'https://grok.com/connectors-oauth-exchange-code/',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

export function getOAuthConfig() {
  const issuer = process.env.VERCEL_ENV === 'production'
    ? PRODUCTION_ORIGIN
    : (process.env.NEXTAUTH_URL || '').replace(/\/+$/, '');
  if (!issuer) throw new Error('NEXTAUTH_URL is not set');
  const secret = process.env.MCP_JWT_SECRET || '';
  if (secret.length < 32) throw new Error('MCP_JWT_SECRET must be set to at least 32 characters');
  return { issuer, resource: `${issuer}/api/mcp`, secret };
}

// ── Redirect addresses ───────────────────────────────────────────────────────

function parseLoopback(uri) {
  let url;
  try { url = new URL(uri); } catch { return null; }
  const plain = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && url.pathname === '/callback'
    && !url.username && !url.password && !url.search && !url.hash;
  return plain ? url : null;
}

export function isAllowedRedirectUri(uri) {
  return APP_CALLBACKS.has(uri) || parseLoopback(uri) !== null;
}

/** Exact match, except that desktop apps may use any loopback port (RFC 8252). */
export function redirectUriMatches(registered, requested) {
  if (!isAllowedRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  const want = parseLoopback(requested);
  return !!want && registered.some((uri) => parseLoopback(uri)?.hostname === want.hostname);
}

// ── Signed values ────────────────────────────────────────────────────────────

const keyFor = (secret) => new TextEncoder().encode(secret);

async function sign(typ, payload, { expiresIn, audience, subject } = {}) {
  const { issuer, secret } = getOAuthConfig();
  const jwt = new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ }).setIssuer(issuer).setIssuedAt().setJti(randomUUID());
  if (expiresIn) jwt.setExpirationTime(expiresIn);
  if (audience) jwt.setAudience(audience);
  if (subject) jwt.setSubject(subject);
  return jwt.sign(keyFor(secret));
}

async function read(typ, token, options = {}) {
  const { issuer, secret } = getOAuthConfig();
  if (typeof token !== 'string') return null;
  try {
    const { payload } = await jwtVerify(token, keyFor(secret), { issuer, typ, algorithms: ['HS256'], ...options });
    return payload;
  } catch {
    return null;
  }
}

/** The client ID carries its own registration, so public sign-ups need no database writes. */
export const createClientId = (redirectUris) => sign('mcp-client', { redirectUris });

export async function readClientId(clientId) {
  const payload = await read('mcp-client', clientId);
  return payload ? { redirectUris: payload.redirectUris } : null;
}

export const createTicket = (payload) => sign('mcp-ticket', payload, { expiresIn: '10m' });
export const readTicket = (ticket) => read('mcp-ticket', ticket, { requiredClaims: ['exp'] });

export const createAccessToken = (email) => sign('at+jwt', { scope: SCOPE }, {
  expiresIn: `${ACCESS_TOKEN_SECONDS}s`, audience: getOAuthConfig().resource, subject: email,
});

export async function verifyAccessToken(token) {
  const payload = await read('at+jwt', token, { audience: getOAuthConfig().resource, requiredClaims: ['exp', 'sub'] });
  const email = payload?.sub?.toLowerCase() || '';
  return email.endsWith(`@${allowedEmailDomain}`) ? { email } : null;
}

export function verifyPkce(verifier, challenge) {
  if (typeof verifier !== 'string' || typeof challenge !== 'string') return false;
  const actual = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ── Recent sign-in ───────────────────────────────────────────────────────────

const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

/** Dashboard sessions renew without asking Google, so connecting needs a fresh sign-in. */
export const isRecentSignIn = (session) => Date.now() - (session?.signedInAt ?? 0) < RECENT_SIGN_IN_MS;

// ── Authorize request ────────────────────────────────────────────────────────

export async function parseAuthorizeRequest(params) {
  const refuse = (message) => ({ ok: false, message });
  if (Object.values(params).some(Array.isArray)) return refuse('The connection link is malformed.');

  const client = await readClientId(params.client_id);
  if (!client) return refuse('This app is not registered. Remove the connector and add it again.');
  if (!redirectUriMatches(client.redirectUris, params.redirect_uri)) return refuse('This app is not approved to connect.');
  if (params.response_type !== 'code') return refuse('This app asked for an unsupported kind of sign-in.');
  if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.code_challenge || '')) {
    return refuse('This app did not send the required security check.');
  }
  if (params.resource && params.resource !== getOAuthConfig().resource) {
    return refuse('This link is for a different connector.');
  }
  return {
    ok: true,
    request: {
      clientId: params.client_id,
      redirectUri: params.redirect_uri,
      codeChallenge: params.code_challenge,
      state: params.state,
    },
  };
}
