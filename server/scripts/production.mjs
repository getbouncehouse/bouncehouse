/**
 * The checks around a production deploy, for .github/workflows/server-production.yml:
 *
 *   production.mjs preflight   before anything changes: this commit, the database and the Worker's secrets
 *   production.mjs smoke       after: that this build is what https://bouncehou.se serves, and works
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { experimental_readRawConfig } from 'wrangler';

const at = (path) => new URL(`../${path}`, import.meta.url);

function need(env, name) {
  assert.ok(env[name], `Missing ${name}: docs/specs/accounts.md -> "One-time setup"`);
  return env[name];
}

/** Throws unless every earlier deployment's tag is in this commit's history. */
export function checkNotOlder(tags, isAncestor) {
  const newer = tags.filter((tag) => !isAncestor(tag));
  assert.deepEqual(newer, [], 'This commit is older than, or apart from, what has been deployed. Start a new run from main');
}

/** Throws unless migrations and the Worker reach one database, the way each has to. */
export function checkDatabase(databaseUrl, hyperdrive) {
  const { hostname, port, pathname } = new URL(databaseUrl);
  assert.doesNotMatch(hostname, /-pooler\./, 'DATABASE_URL must be the direct connection, not the pooled one');
  assert.equal(hyperdrive.caching?.disabled, true, 'Hyperdrive must not cache queries');
  const { origin } = hyperdrive;
  assert.deepEqual(
    [origin.host.replace('-pooler.', '.'), Number(origin.port), origin.database],
    [hostname, Number(port || 5432), decodeURIComponent(pathname.slice(1))],
    'Hyperdrive and DATABASE_URL must name one database',
  );
}

/** Throws unless the Worker has what it signs people in and keeps history with. */
export function checkSecrets(names) {
  const held = new Set(names);
  for (const name of ['AUTH_SECRET', 'HISTORY_SECRET', 'POSTMARK_SERVER_TOKEN']) assert.ok(held.has(name), `The Worker has no ${name}`);
  for (const name of names) {
    const [, provider, half] = name.match(/^(\w+)_CLIENT_(ID|SECRET)$/) ?? [];
    const other = `${provider}_CLIENT_${half === 'ID' ? 'SECRET' : 'ID'}`;
    assert.ok(!provider || held.has(other), `The Worker has ${name} but no ${other}, so all sign-in would fail`);
  }
}

async function preflight(env) {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });
  const listed = git('tag', '--list', 'server/*');
  assert.equal(listed.status, 0, listed.stderr);
  checkNotOlder(
    listed.stdout.split('\n').filter(Boolean),
    (tag) => git('merge-base', '--is-ancestor', tag, 'HEAD').status === 0,
  );
  const { rawConfig: config } = experimental_readRawConfig({ config: at('wrangler.jsonc').pathname });
  const token = need(env, 'CLOUDFLARE_API_TOKEN');
  const cloudflare = async (path) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${config.account_id}/${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.ok(response.ok, `Cloudflare answered ${response.status} for ${path}`);
    return (await response.json()).result;
  };
  checkDatabase(need(env, 'DATABASE_URL'), await cloudflare(`hyperdrive/configs/${config.hyperdrive[0].id}`));
  checkSecrets((await cloudflare(`workers/scripts/${config.name}/secrets`)).map(({ name }) => name));
}

/** Only reads, so all of it can be repeated while a new version spreads. */
export async function smoke(origin, sha, manifest, fetcher = fetch) {
  const get = (path, headers = {}) =>
    fetcher(origin + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  assert.equal((await (await get('/api/health')).json()).revision, sha, 'Another revision is being served');
  // Looks a token nobody has up in Postgres: 503 if it can't be reached or lacks the table.
  const unknown = await get('/api/computer/pairing', { authorization: `Bearer ${randomBytes(32).toString('base64url')}` });
  // Its own refusal, since an unknown path is a 404 as well.
  assert.equal((await unknown.json().catch(() => null))?.code, 'ended', 'The database did not answer');
  assert.equal((await get('/api/auth/csrf')).status, 200, 'Sign-in did not answer');
  assert.deepEqual(await (await get('/desktop-latest.json')).json(), manifest, 'Another update manifest is being served');
  const page = await get('/');
  assert.equal(page.status, 200, 'The page did not answer');
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
}

async function smokeUntilLive(env) {
  const { rawConfig: config } = experimental_readRawConfig({ config: at('wrangler.jsonc').pathname });
  const manifest = JSON.parse(readFileSync(at('public/desktop-latest.json'), 'utf8'));
  for (let left = 11; ; left--) {
    try {
      return await smoke(config.vars.APP_ORIGIN, need(env, 'BUILD_SHA'), manifest);
    } catch (error) {
      if (!left) throw error;
      console.log(`${error.message.split('\n')[0]}. Trying again.`);
      await sleep(5_000);
    }
  }
}

if (import.meta.main) {
  const action = { preflight, smoke: smokeUntilLive }[process.argv[2]];
  try {
    assert.ok(action, 'Use preflight or smoke');
    await action(process.env);
    console.log(`${process.argv[2]} passed`);
  } catch (error) {
    // The message alone: a stack or cause could hold the database's address.
    console.error(error.message);
    process.exitCode = 1;
  }
}
