import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { docs, collection } = vi.hoisted(() => {
  const docs = [];
  const matches = (doc, filter) => Object.entries(filter).every(([key, want]) =>
    (want && typeof want === 'object' && '$gt' in want ? doc[key] > want.$gt : doc[key] === want));
  return {
    docs,
    collection: {
      createIndex: vi.fn(async () => {}),
      insertOne: vi.fn(async (doc) => { docs.push(doc); }),
      findOneAndDelete: vi.fn(async (filter) => {
        const i = docs.findIndex((doc) => matches(doc, filter));
        return i === -1 ? null : docs.splice(i, 1)[0];
      }),
    },
  };
});
vi.mock('@/lib/mongoose', () => ({ default: async () => ({ db: () => ({ collection: () => collection }) }) }));

const { consumeCode, consumeRefreshToken, issueCode, issueRefreshToken } = await import('@/lib/mcp/oauthStore');
const DAY = 24 * 60 * 60 * 1000;
const grant = { email: 'a@lilikoiagency.com', clientId: 'client-1', redirectUri: 'http://localhost/callback', codeChallenge: 'abc' };

beforeEach(() => { docs.length = 0; vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

describe('codes', () => {
  it('uses a code once', async () => {
    const code = await issueCode(grant);
    expect(await consumeCode(code)).toEqual(grant);
    expect(await consumeCode(code)).toBeNull();
  });
  it('expires after 5 minutes', async () => {
    const code = await issueCode(grant);
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(await consumeCode(code)).toBeNull();
  });
  it('ignores values that are not strings', async () => {
    await issueCode(grant);
    expect(await consumeCode({ $gt: '' })).toBeNull();
    expect(await consumeCode(undefined)).toBeNull();
  });
});

describe('refresh tokens', () => {
  const who = { email: grant.email, clientId: grant.clientId };

  it('works once and lasts 30 days', async () => {
    const token = await issueRefreshToken(who);
    const expected = new Date(Date.now() + 30 * DAY);
    expect(await consumeRefreshToken(token, 'client-1')).toEqual({ ...who, signInExpiresAt: expected });
    expect(await consumeRefreshToken(token, 'client-1')).toBeNull();
  });
  it('survives a try from the wrong client', async () => {
    const token = await issueRefreshToken(who);
    expect(await consumeRefreshToken(token, 'client-2')).toBeNull();
    expect(await consumeRefreshToken(token, 'client-1')).not.toBeNull();
  });
  it('keeps the original end date when renewed', async () => {
    const first = await consumeRefreshToken(await issueRefreshToken(who), 'client-1');
    vi.advanceTimersByTime(10 * DAY);
    const renewed = await issueRefreshToken(first);
    expect(docs[0].expiresAt).toEqual(first.signInExpiresAt);
    vi.advanceTimersByTime(20 * DAY + 1);
    expect(await consumeRefreshToken(renewed, 'client-1')).toBeNull();
  });
  it('is not interchangeable with a code', async () => {
    expect(await consumeCode(await issueRefreshToken(who))).toBeNull();
  });
});

it('stores only hashes', async () => {
  const code = await issueCode(grant);
  const token = await issueRefreshToken(grant);
  const stored = JSON.stringify(docs);
  expect(stored).not.toContain(code);
  expect(stored).not.toContain(token);
});
