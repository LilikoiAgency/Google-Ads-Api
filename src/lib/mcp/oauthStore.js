// One-time sign-in codes and refresh tokens for the MCP connector. Only hashes are stored.
import { createHash, randomBytes } from 'node:crypto';
import dbConnect from '../mongoose';

const CODE_MS = 5 * 60 * 1000;
const SIGN_IN_MS = 30 * 24 * 60 * 60 * 1000;

let indexEnsured = false;

async function getCollection() {
  const client = await dbConnect();
  const collection = client.db('tokensApi').collection('McpGrants');
  if (!indexEnsured) {
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    indexEnsured = true;
  }
  return collection;
}

const hash = (value) => createHash('sha256').update(value).digest('hex');

async function issue(kind, grant, expiresAt) {
  const value = randomBytes(32).toString('base64url');
  const collection = await getCollection();
  await collection.insertOne({ _id: hash(value), kind, ...grant, expiresAt });
  return value;
}

/** Finds and deletes in one step, so a value can never be used twice. */
async function consume(kind, value, filter = {}) {
  if (typeof value !== 'string' || !value) return null;
  const collection = await getCollection();
  return collection.findOneAndDelete({ _id: hash(value), kind, expiresAt: { $gt: new Date() }, ...filter });
}

export function issueCode({ email, clientId, redirectUri, codeChallenge }) {
  return issue('code', { email, clientId, redirectUri, codeChallenge }, new Date(Date.now() + CODE_MS));
}

export async function consumeCode(code) {
  const doc = await consume('code', code);
  if (!doc) return null;
  const { email, clientId, redirectUri, codeChallenge } = doc;
  return { email, clientId, redirectUri, codeChallenge };
}

/** Pass signInExpiresAt when renewing, so renewing never extends the 30 days. */
export function issueRefreshToken({ email, clientId, signInExpiresAt = new Date(Date.now() + SIGN_IN_MS) }) {
  return issue('refresh', { email, clientId }, signInExpiresAt);
}

export async function consumeRefreshToken(token, clientId) {
  if (typeof clientId !== 'string') return null;
  const doc = await consume('refresh', token, { clientId });
  return doc ? { email: doc.email, clientId: doc.clientId, signInExpiresAt: doc.expiresAt } : null;
}
