import {
  createBetterAuthWorker,
  type BetterAuthWorkerBindings,
} from '@pgstencil/auth/better-auth-workers';
import { postmarkEmail } from '@pgstencil/auth/postmark';
import { Hono, type Context } from 'hono';
import { remoteFamily, type FamilyNamespace } from './family-object.ts';
import { sessionUser } from './session.ts';
import { FAMILY_PATHS, familyRoutes } from './family-routes.ts';
import { authPolicy } from './policy.ts';

export interface Env extends BetterAuthWorkerBindings {
  ASSETS: { fetch(request: Request): Promise<Response> };
  EMAIL_FROM: string;
  POSTMARK_SERVER_TOKEN: string;
  FAMILIES: FamilyNamespace;
  /** The commit deployed, set by .github/workflows/server-production.yml. */
  BUILD_SHA?: string;
  /** Counts the pairings an address starts. */
  PAIRINGS: { limit(of: { key: string }): Promise<{ success: boolean }> };
}

const auth = createBetterAuthWorker<Env>({
  ...authPolicy,
  email: (env) => postmarkEmail(env.POSTMARK_SERVER_TOKEN, env.EMAIL_FROM),
  emailFrom: (env) => env.EMAIL_FROM,
  // Fixed reason codes only, never an address or token. Seen with `wrangler tail`; nothing is stored.
  diagnostics: {},
});

const families = familyRoutes((c: Context<{ Bindings: Env }>) => ({
  origin: c.env.APP_ORIGIN,
  databaseUrl: c.env.HYPERDRIVE.connectionString,
  email: postmarkEmail(c.env.POSTMARK_SERVER_TOKEN, c.env.EMAIL_FROM),
  emailFrom: c.env.EMAIL_FROM,
  family: (id) => remoteFamily(c.env.FAMILIES, id),
  user: () => sessionUser(c.req.raw, (request) => auth.fetch(request, c.env, c.executionCtx)),
  mayPair: async () => (await c.env.PAIRINGS.limit({ key: c.req.header('cf-connecting-ip') ?? '' })).success,
}));

const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export const app = new Hono<{ Bindings: Env }>();

app.use('*', async (c, next) => {
  await next();
  c.header('Content-Security-Policy', PAGE_POLICY);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Strict-Transport-Security', 'max-age=31536000');
});
// Only the registered address may answer, never another name for this Worker.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (url.protocol === 'http:' && `https://${url.host}` === c.env.APP_ORIGIN)
    return c.redirect(c.env.APP_ORIGIN + url.pathname + url.search, 301);
  if (url.origin !== c.env.APP_ORIGIN)
    return c.json({ message: 'Unknown origin.' }, 421);
  await next();
});
app.all('/api/auth/*', (c) => auth.fetch(c.req.raw, c.env, c.executionCtx));
app.get('/api/providers', (c) => auth.fetch(c.req.raw, c.env, c.executionCtx));
for (const path of FAMILY_PATHS) app.all(path, (c) => families.fetch(c.req.raw, c.env, c.executionCtx));
app.get('/api/health', (c) => c.json({ ok: true, revision: c.env.BUILD_SHA }));
app.all('/api/*', (c) => c.json({ message: 'Not found.' }, 404));
// What installed apps ask for updates. An address with no file gets the page, which is no manifest.
app.get('/desktop-latest.json', async (c) => {
  const manifest = await c.env.ASSETS.fetch(c.req.raw);
  return manifest.headers.get('content-type')?.startsWith('text/html')
    ? c.json({ message: 'Not found.' }, 404)
    : manifest;
});
app.get('*', (c) => c.env.ASSETS.fetch(c.req.raw));
app.onError((_error, c) =>
  c.json({ message: 'Sign-in is temporarily unavailable.' }, 503),
);
