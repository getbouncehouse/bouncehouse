import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { createAuthApp } from '@pgstencil/auth';
import { oauthFromEnvironment } from '@pgstencil/auth/better-auth-oauth';
import { developmentDatabase } from 'pgstencil/database';
import { createServer as createViteServer } from 'vite';
import { migrations } from './migrations.ts';
import { authPolicy } from './policy.ts';

// Fixed, because each provider's callback is registered with its port.
const port = Number(process.env.PORT || 8790);
const origin = `http://localhost:${port}`;

const auth = createAuthApp({
  ...authPolicy,
  databaseUrl: await developmentDatabase(true, migrations),
  origin,
  secret: 'bouncehouse-server-local-development-only',
  // No email leaves this computer: the code is printed here instead.
  email: {
    async send(message) {
      console.log(`\nEmail to ${message.to.join(', ')}: ${message.text}\n`);
    },
  },
  oauth: oauthFromEnvironment(process.env),
});
const api = getRequestListener((request, env) => auth.app.fetch(request, env));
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
