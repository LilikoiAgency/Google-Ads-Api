// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/lib/routeAuth', () => ({ getAllowedSession: vi.fn() }));
vi.mock('@/lib/mcp/oauth', async () => ({ ...(await vi.importActual('@/lib/mcp/oauth')), parseAuthorizeRequest: vi.fn(), createTicket: vi.fn(async () => 'ticket-1') }));
vi.mock('@/app/components/AuthActions', () => ({ SignInButton: ({ callbackUrl }) => <button data-url={callbackUrl}>Sign in</button> }));

const { getAllowedSession } = await import('@/lib/routeAuth');
const { parseAuthorizeRequest } = await import('@/lib/mcp/oauth');
const { default: AuthorizePage } = await import('@/app/connect/authorize/page.jsx');

const params = { client_id: 'c', redirect_uri: 'http://localhost:3118/callback', state: 'a b&c=+' };
const show = async () => render(await AuthorizePage({ searchParams: params }));

beforeEach(() => parseAuthorizeRequest.mockResolvedValue({ ok: true, request: { redirectUri: params.redirect_uri } }));
afterEach(cleanup);

it.each([
  ['signed out', { session: null, email: '', error: 'Unauthorized' }],
  ['signed in long ago', { session: { signedInAt: Date.now() - 11 * 60 * 1000 }, email: 'a@lilikoiagency.com', error: null }],
  ['signed in before sign-in times were kept', { session: {}, email: 'a@lilikoiagency.com', error: null }],
])('asks someone %s to sign in and keeps every parameter', async (_name, session) => {
  getAllowedSession.mockResolvedValue(session);
  await show();
  expect(screen.queryByText('Allow')).toBeNull();
  const back = new URL(screen.getByText('Sign in').dataset.url, 'https://app.test');
  expect(back.pathname).toBe('/connect/authorize');
  expect(Object.fromEntries(back.searchParams)).toEqual(params);
});

it('offers Allow after a recent sign-in', async () => {
  getAllowedSession.mockResolvedValue({ session: { signedInAt: Date.now() }, email: 'a@lilikoiagency.com', error: null });
  const { container } = await show();
  expect(screen.getByText('Allow')).toBeTruthy();
  expect(container.textContent).toContain('a@lilikoiagency.com');
  expect(container.querySelector('input[name=ticket]').value).toBe('ticket-1');
});
