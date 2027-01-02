// The family's Durable Object in workerd: the crypto and the alarm that Node stands in for elsewhere.
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { expect, test } from 'vitest';
import { KEPT_MS } from '../worker/history.ts';

const DAY = 24 * 3_600_000;

const WORKER = `
import { FamilyObject, remoteFamily } from './worker/family-object.ts';
export class Tested extends FamilyObject {
  planned() { return this.ctx.storage.getAlarm(); }
}
export default {
  async fetch(request, env) {
    const [method, ...args] = await request.json();
    return Response.json(await (method === 'planned' ? env.FAMILIES.getByName('1').planned() : remoteFamily(env.FAMILIES, 1)[method](...args)) ?? null);
  },
};`;

test('history is sealed, read back and planned to be forgotten in workerd', async () => {
  const bundle = await build({
    stdin: { contents: WORKER, resolveDir: process.cwd() },
    bundle: true, write: false, format: 'esm', platform: 'node', external: ['node:*', 'cloudflare:*'],
  });
  const worker = new Miniflare(convertV4MiniflareOptions({
    name: 'family', modules: true, script: bundle.outputFiles[0]!.text, compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'],
    bindings: { HISTORY_SECRET: 'a-test-secret' }, durableObjects: { FAMILIES: { className: 'Tested', useSQLite: true } },
  } as Parameters<typeof convertV4MiniflareOptions>[0]));
  try {
    const call = async (...args: unknown[]) => (await worker.dispatchFetch('http://family/', { method: 'POST', body: JSON.stringify(args) })).json() as any;
    const tokenHash = Buffer.alloc(32, 7).toString('base64url');
    await call('join', {
      tokenHash, name: 'PC', os: 'os', version: '1', adult: { id: 1, name: 'Dana' }, you: null, children: [], changed: [], known: [], timeZone: 'UTC',
    });
    const personId = await call('addChild', 'Mia');
    expect(await call('planned')).toBeNull();
    const now = Date.now();
    const visit = (id: number, startedMs: number) => ({
      id, personId, startedMs, lastMs: startedMs + 5_000, activeMs: 4_000, unsharedMs: 4_000, activityId: null, candyMs: 0, activityMs: 0, site: 'poki.com', url: 'https://poki.com/', title: 'Tetris',
    });
    expect(await call('takeVisits', tokenHash, [visit(1, now)])).toEqual({ state: 'ok' });
    expect(await call('planned')).toBe(now + KEPT_MS);
    // An older one sent late is forgotten sooner, but the object wakes at most daily.
    await call('takeVisits', tokenHash, [visit(2, now - KEPT_MS + 60_000)]);
    const planned = await call('planned');
    expect(planned).toBeGreaterThanOrEqual(now + DAY);
    expect(planned).toBeLessThan(now + DAY + 60_000);
    expect(await call('readVisits', tokenHash, personId, null, null)).toMatchObject({
      state: 'ok', visits: [{ visitId: 1, url: 'https://poki.com/', title: 'Tetris', site: { domain: 'poki.com' } }, { visitId: 2 }], before: null,
    });
  } finally {
    await worker.dispose();
  }
});
