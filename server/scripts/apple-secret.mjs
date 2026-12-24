#!/usr/bin/env node
/**
 * Makes Apple's client secret, a signed token that lasts 180 days, and writes
 * it to stdout so it can go straight into a secret store:
 *
 *   pnpm --silent apple-secret TEAM_ID KEY_ID SERVICES_ID AuthKey.p8 | pnpm exec wrangler secret put APPLE_CLIENT_SECRET
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [team, keyId, servicesId, keyFile] = process.argv.slice(2);
if (!keyFile) {
  console.error('Usage: apple-secret TEAM_ID KEY_ID SERVICES_ID AuthKey.p8');
  process.exit(1);
}
const now = Math.floor(Date.now() / 1000);
const exp = now + 180 * 24 * 3600;
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({
  iss: team,
  iat: now,
  exp,
  aud: 'https://appleid.apple.com',
  sub: servicesId,
})}`;
const signature = sign('sha256', Buffer.from(unsigned), {
  key: createPrivateKey(readFileSync(keyFile)),
  dsaEncoding: 'ieee-p1363',
});
process.stdout.write(`${unsigned}.${signature.toString('base64url')}`);
console.error(`Expires ${new Date(exp * 1000).toISOString()}. Apple sign-in stops then; set a reminder.`);
