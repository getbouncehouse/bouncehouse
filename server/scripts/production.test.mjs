import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { nextTag, productionDay, recordDeployment } from './production-tag.mjs';
import { checkDatabase, checkNotOlder, checkSecrets, smoke } from './production.mjs';

test('a day is Los Angeles time, across UTC midnight and daylight saving', () => {
  assert.equal(productionDay('2026-09-11T06:59:59Z'), '2026-09-10');
  assert.equal(productionDay('2026-09-11T07:00:00Z'), '2026-09-11');
  assert.equal(productionDay('2026-01-02T07:59:59Z'), '2026-01-01');
  assert.throws(() => productionDay('invalid'));
});

test('another deployment that day takes the next number, never one from a gap', () => {
  const day = '2026-09-10';
  assert.equal(nextTag(day, []), 'server/2026-09-10');
  assert.equal(nextTag(day, ['server/2026-09-10']), 'server/2026-09-10--r2');
  assert.equal(nextTag(day, ['server/2026-09-10', 'server/2026-09-10--r10']), 'server/2026-09-10--r11');
  assert.equal(nextTag(day, ['server/2026-09-09--r20', 'server/2026-09-10-other']), 'server/2026-09-10');
});

test('a deployment is tagged once, however often the job runs', async () => {
  const refs = [];
  const tags = new Map();
  const api = async (path, body) => {
    if (path.includes('/matching-refs/')) return refs;
    if (!body) return tags.get(path.split('/').at(-1));
    if (path.endsWith('/refs')) return refs.push({ ref: body.ref, object: { type: 'tag', sha: body.sha } });
    const sha = String(tags.size + 1).padStart(40, '0');
    tags.set(sha, { message: body.message, object: { type: body.type, sha: body.object } });
    return { sha };
  };
  const one = { repository: 'a/b', sha: 'a'.repeat(40), verifiedAt: '2026-09-10T22:49:39Z', deploymentId: '123/2' };
  assert.equal(await recordDeployment(one, api), 'server/2026-09-10');
  assert.equal(await recordDeployment(one, api), 'server/2026-09-10');
  assert.equal(refs.length, 1);
  assert.match([...tags.values()][0].message, /runs\/123\/attempts\/2/);
  await assert.rejects(recordDeployment({ ...one, sha: 'b'.repeat(40) }, api), /different commit/);
  assert.equal(await recordDeployment({ ...one, deploymentId: '124/1' }, api), 'server/2026-09-10--r2');
});

test('a commit without every earlier deployment in its history is refused', () => {
  checkNotOlder([], () => false);
  checkNotOlder(['server/2026-09-10'], () => true);
  assert.throws(() => checkNotOlder(['server/2026-09-10', 'server/2026-09-11'], (tag) => tag.endsWith('10')), /older/);
});

test('migrations and the Worker must reach one database, uncached, migrations directly', () => {
  const url = 'postgresql://owner:secret@ep-one.us-east-2.aws.neon.tech/house?sslmode=require';
  const origin = { host: 'ep-one.us-east-2.aws.neon.tech', port: 5432, database: 'house' };
  const caching = { disabled: true };
  checkDatabase(url, { origin, caching });
  checkDatabase(url, { origin: { ...origin, host: 'ep-one-pooler.us-east-2.aws.neon.tech' }, caching });
  assert.throws(() => checkDatabase(url, { origin, caching: { disabled: false } }), /cache/);
  assert.throws(() => checkDatabase(url, { origin: { ...origin, database: 'other' }, caching }), /one database/);
  assert.throws(() => checkDatabase(url.replace('ep-one', 'ep-one-pooler'), { origin, caching }), /direct/);
});

test('a provider needs both its secrets', () => {
  const always = ['AUTH_SECRET', 'HISTORY_SECRET', 'POSTMARK_SERVER_TOKEN'];
  checkSecrets(always);
  checkSecrets([...always, 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
  assert.throws(() => checkSecrets([...always, 'GOOGLE_CLIENT_ID']), /no GOOGLE_CLIENT_SECRET/);
  assert.throws(() => checkSecrets([...always, 'APPLE_CLIENT_SECRET']), /no APPLE_CLIENT_ID/);
  assert.throws(() => checkSecrets(['AUTH_SECRET', 'HISTORY_SECRET']), /POSTMARK/);
  assert.throws(() => checkSecrets(['AUTH_SECRET', 'POSTMARK_SERVER_TOKEN']), /HISTORY_SECRET/);
});

test('the live check fails for another revision, database or manifest', async () => {
  const sha = 'a'.repeat(40);
  const manifest = { version: '1.2.3' };
  const live = (changed = {}) => async (url) => {
    const { pathname } = new URL(url);
    const answers = {
      '/api/health': () => Response.json({ ok: true, revision: sha }),
      '/api/computer/pairing': () => Response.json({ code: 'ended' }, { status: 404 }),
      '/api/auth/csrf': () => Response.json({}),
      '/desktop-latest.json': () => Response.json(manifest),
      '/': () => new Response('', { headers: { 'content-security-policy': "default-src 'none'" } }),
      ...changed,
    };
    return answers[pathname]();
  };
  const check = (changed) => smoke('https://bouncehou.se', sha, manifest, live(changed));
  await check();
  await assert.rejects(check({ '/api/health': () => Response.json({ ok: true }) }), /revision/);
  await assert.rejects(check({ '/api/computer/pairing': () => new Response('', { status: 503 }) }), /database/);
  const missing = () => Response.json({ message: 'Not found.' }, { status: 404 });
  await assert.rejects(check({ '/api/computer/pairing': missing }), /database/);
  await assert.rejects(check({ '/desktop-latest.json': () => Response.json({ version: '1.2.2' }) }), /manifest/);
});

// Stand-ins for the tools: `docker` fails, so a run that gets past the key stops at the dump.
test('a key that is not post-quantum is refused before anything is dumped', { skip: process.platform === 'win32' }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'backup-test-'));
  const run = (identity) => {
    writeFileSync(join(folder, 'log'), '');
    const { status, stderr } = spawnSync(process.execPath, [new URL('./production-backup.mjs', import.meta.url).pathname], {
      env: { PATH: `${folder}:/usr/bin:/bin`, DATABASE_URL: 'postgres://owner:secret@db.invalid/house', BACKUP_AGE_IDENTITY: identity },
      encoding: 'utf8',
    });
    assert.equal(status, 1);
    assert.doesNotMatch(stderr, /secret|db\.invalid/);
    return { stderr, docker: readFileSync(join(folder, 'log'), 'utf8') };
  };
  try {
    for (const [name, body] of [
      ['age-keygen', 'read -r key < "$2"\ncase "$key" in AGE-SECRET-KEY-PQ-1*) echo age1pq1one ;; *) echo age1one ;; esac'],
      ['docker', `echo "$*" >> '${join(folder, 'log')}'\nexit 1`],
    ]) {
      writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(folder, name), 0o755);
    }
    const ordinary = run('AGE-SECRET-KEY-1ONE');
    assert.match(ordinary.stderr, /post-quantum/);
    assert.doesNotMatch(ordinary.docker, /pg_dump/);
    const good = run('AGE-SECRET-KEY-PQ-1ONE');
    assert.match(good.stderr, /the dump failed/);
    assert.match(good.docker, /pg_dump/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
