import { expect, test } from 'vitest';
import { elapse, origin, ours, start } from './server.ts';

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

test('what a deploy is checked by: the revision, and a database lookup that needs no login', async () => {
  const { worker } = await start();
  const health = await worker.dispatchFetch(`${origin}/api/health`);
  expect(await health.json()).toEqual({ ok: true, revision: 'a'.repeat(40) });
  const unknown = await worker.dispatchFetch(`${origin}/api/computer/pairing`, {
    headers: { authorization: `Bearer ${'a'.repeat(43)}` },
  });
  expect(await unknown.json()).toMatchObject({ code: 'ended' });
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
