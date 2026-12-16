import { afterEach, expect, it, vi } from 'vitest';
import { authOptions } from '@/lib/auth';

afterEach(() => vi.useRealTimers());

it('keeps the time of the real Google sign-in, not of later visits', async () => {
  vi.useFakeTimers();
  const { jwt, session } = authOptions.callbacks;
  const signedInAt = Date.now();
  let token = await jwt({ token: {}, user: { email: 'a@lilikoiagency.com' } });
  vi.advanceTimersByTime(60 * 60 * 1000);
  token = await jwt({ token });
  expect(await session({ session: { user: {} }, token })).toEqual({ user: { email: 'a@lilikoiagency.com' }, signedInAt });
});
