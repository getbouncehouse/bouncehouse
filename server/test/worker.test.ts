import { build } from 'esbuild';
import {
  convertV4MiniflareOptions,
  Miniflare,
  Response as WorkerResponse,
  type Request as WorkerRequest,
} from 'miniflare';
import { builtinModules } from 'node:module';
import { sql } from 'kysely';
import { prepareTemplate } from 'pgstencil/database';
import { connectDatabase } from 'pgstencil/postgres';
import { createTestContext } from 'pgstencil/testing';
import { afterEach, beforeAll, expect, test } from 'vitest';
import { migrations } from '../worker/migrations.ts';
import { betterAuthCredentials, endpointPaths, mockOAuthServer, type GrantOptions } from './oauth-server.ts';

const origin = 'https://bouncehou.se';
const ours = ['google', 'apple', 'microsoft', 'facebook'] as const;
type Ours = (typeof ours)[number];
type Mail = Record<'From' | 'To' | 'Subject' | 'TextBody' | 'HtmlBody', string>;
let script: string;
const cleanups: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  await prepareTemplate(migrations);
  const bundle = await build({
    entryPoints: ['worker/worker.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    conditions: ['workerd', 'worker'],
    external: ['node:*', 'cloudflare:*'],
    alias: Object.fromEntries(
      builtinModules.filter((name) => !name.startsWith('node:')).map((name) => [name, `node:${name}`]),
    ),
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire('/worker.js');",
    },
  });
  script = bundle.outputFiles[0]!.text;
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Ages every sign-in limit, as if `minutes` had passed. */
async function elapse(url: string, minutes: number) {
  const db = connectDatabase(url);
  try {
    await sql`UPDATE pgstencil_auth_limits SET started_at = started_at - make_interval(mins => ${minutes})`.execute(db);
    await sql`UPDATE "rateLimit" SET "lastRequest" = "lastRequest" - ${minutes * 60_000}`.execute(db);
  } finally {
    await db.destroy();
  }
}

/** The production Worker in workerd, on its own Postgres, with stand-ins for Postmark and the providers. */
async function start(enabled: readonly Ours[] = ours, files: Record<string, unknown> = {}) {
  const context = await createTestContext({ migrations });
  cleanups.push(() => context.close());
  const provider = await mockOAuthServer({ betterAuth: true });
  cleanups.push(() => provider.close());
  const codes: string[] = [];
  const mails: Mail[] = [];
  const outboundService = async (request: WorkerRequest) => {
    const url = new URL(request.url);
    if (url.href === 'https://api.postmarkapp.com/email') {
      const mail = (await request.json()) as Mail;
      expect(mail.From).toBe('Bounce House <signin@bouncehou.se>');
      mails.push(mail);
      codes.push(mail.TextBody.match(/\b\d+\b/)![0]);
      return WorkerResponse.json({ ErrorCode: 0 });
    }
    const path = endpointPaths[url.origin + url.pathname];
    if (!path) throw new Error(`Unexpected outbound request: ${url.origin}${url.pathname}`);
    const response = await fetch(provider.origin + path + url.search, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      ...(request.method === 'POST' ? { body: await request.text() } : {}),
    });
    return new WorkerResponse(await response.arrayBuffer(), {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  const bindings: Record<string, string> = {
    APP_ORIGIN: origin,
    AUTH_SECRET: 'a-test-secret-with-at-least-32-characters',
    EMAIL_FROM: 'Bounce House <signin@bouncehou.se>',
    POSTMARK_SERVER_TOKEN: 'test-token',
  };
  for (const id of enabled) {
    bindings[`${id.toUpperCase()}_CLIENT_ID`] = betterAuthCredentials[id].clientId;
    bindings[`${id.toUpperCase()}_CLIENT_SECRET`] = betterAuthCredentials[id].clientSecret;
  }
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      name: 'account',
      modules: true,
      script,
      compatibilityDate: '2026-09-08',
      compatibilityFlags: ['nodejs_compat'],
      bindings,
      // Docker publishes Postgres on IPv4 only, and on Windows workerd hangs on `localhost`'s IPv6 address.
      hyperdrives: { HYPERDRIVE: context.database.url.replace('localhost', '127.0.0.1') },
      serviceBindings: {
        ASSETS: (request: WorkerRequest) => {
          const file = files[new URL(request.url).pathname];
          return file
            ? WorkerResponse.json(file)
            : new WorkerResponse('<!doctype html>', { headers: { 'content-type': 'text/html' } });
        },
      },
      outboundService,
    } as Parameters<typeof convertV4MiniflareOptions>[0]),
  );
  cleanups.push(() => worker.dispose());
  await worker.ready;

  function browser() {
    const jar = new Map<string, string>();
    const cookies: string[] = [];
    async function request(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
      const response = await worker.dispatchFetch(new URL(path, origin).href, {
        ...init,
        redirect: 'manual',
        headers: {
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
          'cf-connecting-ip': '203.0.113.10',
          ...init.headers,
        },
      });
      for (const cookie of response.headers.getSetCookie()) {
        cookies.push(cookie);
        const [name, ...value] = cookie.split(';')[0]!.split('=');
        jar.set(name!, value.join('='));
      }
      return response;
    }
    async function post(path: string, body: unknown, from = origin) {
      const { csrf } = (await (await request('/api/auth/csrf')).json()) as { csrf: string };
      return request(`/api/auth/${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { origin: from, 'content-type': 'application/json', 'x-csrf-token': csrf },
      });
    }
    async function email(address: string) {
      const sent = await post('email-otp/send-verification-otp', { email: address, type: 'sign-in' });
      expect(sent.status).toBe(200);
      return post('sign-in/email-otp', { email: address, otp: codes.pop() });
    }
    /** Signs in at `id`, and returns where its callback leaves the browser. */
    async function oauth(id: Ours, person: GrantOptions = {}) {
      const started = await post('sign-in/social', { provider: id });
      expect(started.status).toBe(200);
      const { url } = (await started.json()) as { url: string };
      expect(new URL(url).searchParams.get('redirect_uri')).toBe(`${origin}/api/auth/callback/${id}`);
      const back = provider.authorize(id, new URL(url), person);
      let path = back.href;
      if (id === 'apple') {
        // Apple posts its answer from its own site, without our cookies.
        const relay = await worker.dispatchFetch(origin + back.pathname, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            origin: 'https://appleid.apple.com',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: back.searchParams.toString(),
        });
        expect(relay.status).toBe(302);
        path = relay.headers.get('location')!;
      }
      const result = await request(path);
      expect([302, 303]).toContain(result.status);
      return new URL(result.headers.get('location')!, origin);
    }
    const user = async () =>
      ((await (await request('/api/auth/get-session')).json()) as { user: { id: string; email: string } } | null)
        ?.user ?? null;
    return { request, post, email, oauth, user, cookies };
  }
  return { worker, browser, codes, mails, database: context.database.url };
}

test('an emailed code signs in, and signing out ends the login', async () => {
  const { browser } = await start();
  const parent = browser();
  expect(await parent.user()).toBeNull();
  expect((await parent.email('parent@example.test')).status).toBe(200);
  expect(await parent.user()).toMatchObject({ email: 'parent@example.test' });
  expect((await parent.post('sign-out', {})).status).toBe(200);
  expect(await parent.user()).toBeNull();
});

test('the emailed code is 6 digits, in both parts and never in the subject', async () => {
  const { browser, codes, mails } = await start();
  const parent = browser();
  const address = 'parent@example.test';
  expect((await parent.post('email-otp/send-verification-otp', { email: address, type: 'sign-in' })).status).toBe(200);
  const [code] = codes;
  const [mail] = mails;
  expect(code).toMatch(/^\d{6}$/);
  expect(mail).toMatchObject({ To: address, Subject: 'Your Bounce House sign-in code' });
  expect(mail!.TextBody).toContain(`\n${code}\n`);
  expect(mail!.TextBody).toContain('10 minutes');
  // One unbroken run of digits, so it copies clean.
  expect(mail!.HtmlBody).toContain(`>${code}<`);
  expect(mail!.HtmlBody).toContain('10 minutes');
  expect((await parent.post('sign-in/email-otp', { email: address, otp: code })).status).toBe(200);
  expect(await parent.user()).toMatchObject({ email: address });
});

test('three wrong guesses end a code', async () => {
  const { browser, codes, database } = await start();
  const parent = browser();
  const email = 'parent@example.test';
  await parent.post('email-otp/send-verification-otp', { email, type: 'sign-in' });
  const code = codes[0]!;
  const wrong = code === '000000' ? '000001' : '000000';
  for (let guess = 0; guess < 3; guess++)
    expect((await parent.post('sign-in/email-otp', { email, otp: wrong })).status).toBe(400);
  // Past the per-minute limit, so only the guesses can refuse the right code.
  await elapse(database, 2);
  expect((await parent.post('sign-in/email-otp', { email, otp: code })).status).toBe(403);
  expect(await parent.user()).toBeNull();
});

test('one address gets 20 codes a day, however long the sender waits between them', async () => {
  const { browser, codes, database } = await start();
  const parent = browser();
  const send = async () =>
    (await parent.post('email-otp/send-verification-otp', { email: 'parent@example.test', type: 'sign-in' })).status;
  for (let sent = 0; sent < 20; sent++) {
    expect(await send()).toBe(200);
    await elapse(database, 16);
  }
  expect(await send()).toBe(429);
  expect(codes).toHaveLength(20);
  await elapse(database, 24 * 60);
  expect(await send()).toBe(200);
});

test('a wrong code is refused', async () => {
  const { browser } = await start();
  const parent = browser();
  await parent.post('email-otp/send-verification-otp', { email: 'parent@example.test', type: 'sign-in' });
  const refused = await parent.post('sign-in/email-otp', { email: 'parent@example.test', otp: 'not-it' });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(refused.status).toBeLessThan(500);
  expect(await parent.user()).toBeNull();
});

test('Google, Apple and Microsoft with one address open one account', async () => {
  const { browser } = await start();
  const ids = new Set<string>();
  for (const id of ['google', 'apple', 'microsoft'] as const) {
    const parent = browser();
    expect((await parent.oauth(id, { email: 'parent@gmail.com' })).href).toBe(`${origin}/`);
    const user = await parent.user();
    expect(user).toMatchObject({ email: 'parent@gmail.com' });
    ids.add(user!.id);
  }
  expect(ids.size).toBe(1);
});

// Google's word is enough only for addresses it runs, and this one it does not.
test.each(['google', 'facebook'] as const)('%s asks for an email code once, then signs in directly', async (id) => {
  const { browser } = await start();
  const person = { email: 'parent@example.test' };
  const first = browser();
  const refused = await first.oauth(id, person);
  expect(refused.searchParams.get('error')).toBe('email_verification_required');
  expect(refused.searchParams.get('provider')).toBe(id);
  expect(await first.user()).toBeNull();
  expect((await first.email(person.email)).status).toBe(200);
  expect((await first.oauth(id, person)).search).toBe('');

  const later = browser();
  expect((await later.oauth(id, person)).search).toBe('');
  expect((await later.user())!.id).toBe((await first.user())!.id);
});

test('an unverified Microsoft address opens no account', async () => {
  const { browser } = await start();
  const stranger = browser();
  const refused = await stranger.oauth('microsoft', { email: 'parent@example.test', verified: false });
  expect(refused.searchParams.has('error')).toBe(true);
  expect(await stranger.user()).toBeNull();
});

test('only providers with credentials are offered', async () => {
  const { browser } = await start(['google']);
  const parent = browser();
  expect(await (await parent.request('/api/providers')).json()).toEqual(['google']);
  expect((await parent.post('sign-in/social', { provider: 'facebook' })).ok).toBe(false);
});

test('the update manifest is served as deployed, and is missing rather than the page', async () => {
  const path = '/desktop-latest.json';
  const none = await start();
  expect((await none.worker.dispatchFetch(origin + path)).status).toBe(404);
  const manifest = { version: '1.2.3' };
  const some = await start(ours, { [path]: manifest });
  const served = await some.worker.dispatchFetch(origin + path);
  expect([served.status, await served.json()]).toEqual([200, manifest]);
});

test('other sites and other hostnames are refused, and pages carry the policy', async () => {
  const { worker, browser } = await start();
  const parent = browser();
  expect((await parent.email('parent@example.test')).status).toBe(200);
  // The retro player is a sibling, so a browser attaches the login cookie to requests it makes here.
  for (const from of ['https://bouncehousebrowser.com', 'https://retro.bouncehou.se'])
    expect((await parent.post('sign-out', {}, from)).status).toBe(403);
  expect(await parent.user()).not.toBeNull();
  // Host-only cookies: no subdomain receives or can replace them.
  const cookies = (await browser().request('/api/auth/csrf')).headers.getSetCookie();
  expect(cookies.length).toBeGreaterThan(0);
  for (const cookie of [...cookies, ...parent.cookies]) {
    expect(cookie).toMatch(/^__Host-/);
    expect(cookie).not.toMatch(/domain=/i);
  }
  expect((await worker.dispatchFetch('https://elsewhere.example/')).status).toBe(421);
  const plain = await worker.dispatchFetch('http://bouncehou.se/?a=1', { redirect: 'manual' });
  expect([plain.status, plain.headers.get('location')]).toEqual([301, `${origin}/?a=1`]);
  const page = await parent.request('/');
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect((await parent.request('/api/nothing')).status).toBe(404);
});
