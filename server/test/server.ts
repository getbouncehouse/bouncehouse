// The production Worker in workerd, for every test file here.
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
import { afterEach, beforeAll, expect } from 'vitest';
import { migrations } from '../worker/migrations.ts';
import { betterAuthCredentials, endpointPaths, mockOAuthServer, type GrantOptions } from './oauth-server.ts';

export const origin = 'https://bouncehou.se';
export const ours = ['google', 'apple', 'microsoft', 'facebook'] as const;
type Ours = (typeof ours)[number];
export type Mail = Record<'From' | 'To' | 'Subject' | 'TextBody' | 'HtmlBody', string>;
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
export async function elapse(url: string, minutes: number) {
  const db = connectDatabase(url);
  try {
    await sql`UPDATE pgstencil_auth_limits SET started_at = started_at - make_interval(mins => ${minutes})`.execute(db);
    await sql`UPDATE "rateLimit" SET "lastRequest" = "lastRequest" - ${minutes * 60_000}`.execute(db);
  } finally {
    await db.destroy();
  }
}

/** The production Worker in workerd, on its own Postgres, with stand-ins for Postmark and the providers. */
export async function start(enabled: readonly Ours[] = ours, files: Record<string, unknown> = {}) {
  const context = await createTestContext({ migrations });
  cleanups.push(() => context.close());
  const provider = await mockOAuthServer({ betterAuth: true });
  cleanups.push(() => provider.close());
  const codes: string[] = [];
  const mails: Mail[] = [];
  /** Addresses Postmark refuses. */
  const unreachable = new Set<string>();
  const outboundService = async (request: WorkerRequest) => {
    const url = new URL(request.url);
    if (url.href === 'https://api.postmarkapp.com/email') {
      const mail = (await request.json()) as Mail;
      expect(mail.From).toBe('Bounce House <signin@bouncehou.se>');
      if (unreachable.has(mail.To)) return WorkerResponse.json({ ErrorCode: 406, Message: 'Inactive recipient' }, { status: 422 });
      mails.push(mail);
      const code = mail.TextBody.match(/^\d{6}$/m);
      if (code) codes.push(code[0]);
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
    BUILD_SHA: 'a'.repeat(40),
    AUTH_SECRET: 'a-test-secret-with-at-least-32-characters',
    HISTORY_SECRET: 'another-test-secret-with-at-least-32-characters',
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
      durableObjects: { FAMILIES: { className: 'FamilyObject', useSQLite: true } },
      ratelimits: { PAIRINGS: { namespace_id: '1', simple: { limit: 10, period: 60 } } },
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
  return { worker, browser, codes, mails, unreachable, database: context.database.url };
}
