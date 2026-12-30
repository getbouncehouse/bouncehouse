/**
 * Backs up the production database before a migration, for
 * .github/workflows/server-production.yml. The dump and the key exist only in a
 * private temporary folder; what leaves it is one encrypted archive, once it
 * has been decrypted and restored into an empty Postgres.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// At least production's major version, which an older pg_dump refuses. Not 18.6,
// whose dumps of an altered table can fail to restore.
const IMAGE = 'postgres:18.7-alpine';

function run(step, command, args, env = process.env) {
  const result = spawnSync(command, args, { env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  // Not its output, which can hold rows or the database's address.
  if (result.status !== 0) throw new Error(`Backup: ${step} failed (exit ${result.status ?? result.error?.code})`);
  return result.stdout.trim();
}

/** Writes the encrypted archive into `output`, and returns its path. */
export async function backup({ databaseUrl, identity, output, ssl = { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' } }) {
  assert.ok(databaseUrl && identity, 'Missing DATABASE_URL or BACKUP_AGE_IDENTITY: docs/specs/accounts.md -> "One-time setup"');
  const url = new URL(databaseUrl);
  const connection = {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGCONNECT_TIMEOUT: '30',
    ...ssl,
  };
  const folder = mkdtempSync(join(tmpdir(), 'bouncehouse-backup-'));
  const container = `bouncehouse-restore-${randomUUID()}`;
  const file = (name) => join(folder, name);
  try {
    writeFileSync(file('identity'), `${identity.trim()}\n`, { mode: 0o600 });
    const recipient = run('reading the key', 'age-keygen', ['-y', file('identity')]);
    // Anyone can download the archive and keep it until an ordinary key can be broken.
    assert.match(recipient, /^age1pq1/, 'BACKUP_AGE_IDENTITY must be a post-quantum key, from `age-keygen -pq`');
    run(
      'the dump',
      'docker',
      [
        'run', '--rm', '--user', `${process.getuid()}:${process.getgid()}`,
        ...Object.keys(connection).flatMap((name) => ['-e', name]),
        '-v', `${folder}:/backup`,
        IMAGE, 'pg_dump', '--format=custom', '--no-owner', '--no-acl', '--file=/backup/dump',
      ],
      { ...process.env, ...connection },
    );
    run('encrypting', 'age', ['-r', recipient, '-o', file('dump.age'), file('dump')]);
    run('decrypting', 'age', ['-d', '-i', file('identity'), '-o', file('restored'), file('dump.age')]);
    run('starting Postgres', 'docker', ['run', '-d', '--rm', '--name', container, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', IMAGE]);
    // Over TCP, which only the final server answers, not the one that initializes the image.
    const ready = ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'];
    for (let left = 30; spawnSync('docker', ready, { stdio: 'ignore' }).status !== 0; left--) {
      assert.ok(left, 'Backup: the Postgres to restore into did not start');
      await sleep(1000);
    }
    run('copying the dump', 'docker', ['cp', file('restored'), `${container}:/tmp/dump`]);
    run('restoring', 'docker', [
      'exec', container, 'pg_restore', '--host=127.0.0.1', '--username=postgres', '--dbname=postgres',
      '--no-owner', '--no-acl', '--exit-on-error', '/tmp/dump',
    ]);
    mkdirSync(output, { recursive: true });
    const archive = join(output, `${new Date().toISOString().replaceAll(':', '-')}.dump.age`);
    copyFileSync(file('dump.age'), archive);
    return archive;
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await backup({
      databaseUrl: process.env.DATABASE_URL,
      identity: process.env.BACKUP_AGE_IDENTITY,
      output: fileURLToPath(new URL('../dist/backup/', import.meta.url)),
    });
    console.log('Backed up, encrypted, and restored from the encrypted copy');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
