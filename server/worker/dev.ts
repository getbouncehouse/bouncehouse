import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { createAuthApp } from '@pgstencil/auth';
import { oauthFromEnvironment } from '@pgstencil/auth/better-auth-oauth';
import type { EmailSender } from 'pgstencil/email';
import { developmentDatabase } from 'pgstencil/database';
import { Hono } from 'hono';
import { createServer as createViteServer } from 'vite';
import { migrations } from './migrations.ts';
import { familyRoutes, FAMILY_PATHS } from './family-routes.ts';
import { localFamilies } from './local-families.ts';
import { authPolicy } from './policy.ts';
import { sessionUser } from './session.ts';

// Fixed, because each provider's callback is registered with its port.
const port = Number(process.env.PORT || 8790);
const origin = `http://localhost:${port}`;

const databaseUrl = await developmentDatabase(true, migrations);
// No email leaves this computer: it is printed here instead.
const email: EmailSender = {
  async send(message) {
    console.log(`\nEmail to ${message.to.join(', ')}: ${message.text}\n`);
  },
};
const auth = createAuthApp({
  ...authPolicy,
  databaseUrl,
  origin,
  secret: 'bouncehouse-server-local-development-only',
  email,
  oauth: oauthFromEnvironment(process.env),
});
// Beside the database they belong to: a family is only its number there.
const family = localFamilies(`.pgstencil/families-${new URL(databaseUrl).pathname.slice(1)}`, 'bouncehouse-server-local-development-only');
const app = new Hono();
const families = familyRoutes((c) => ({
  origin,
  databaseUrl,
  email,
  emailFrom: 'signin@localhost',
  family,
  user: () => sessionUser(c.req.raw, (request) => auth.app.fetch(request, c.env)),
  mayPair: async () => true,
}));
for (const path of FAMILY_PATHS) app.all(path, (c) => families.fetch(c.req.raw, c.env));
app.all('*', (c) => auth.app.fetch(c.req.raw, c.env));
const api = getRequestListener((request, env) => app.fetch(request, env));
const server = createServer((request, response) => {
  if (request.url?.startsWith('/api/')) void api(request, response);
  else vite.middlewares(request, response);
});
const vite = await createViteServer({
  server: { middlewareMode: true, hmr: { server } },
  appType: 'spa',
});
server.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () =>
  console.log(`Bounce House account: ${origin}\nSign-in codes are printed here.`),
);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => {
    server.close();
    await vite.close();
    await auth.close();
    process.exit(0);
  });
