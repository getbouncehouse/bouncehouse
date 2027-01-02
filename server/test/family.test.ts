import { randomBytes } from 'node:crypto';
import { queryDatabase } from 'pgstencil/postgres';
import { expect, test } from 'vitest';
import { origin, start } from './server.ts';

type Server = Awaited<ReturnType<typeof start>>;
type Browser = ReturnType<Server['browser']>;
interface Person {
  id: number; name: string; playerKey: string; isChild: boolean; avatar: string; color: number; lastChangedMs: number; cardCode: string | null;
}
const system = { os: 'macOS 27.3', version: '1.4.0' };
const look = { avatar: '🦊', color: 0xe2552d };
const someone = (name: string) => ({ playerKey: randomBytes(16).toString('base64url'), name, ...look });

/** What a phone sends: the page's own origin, and the login's cookie. */
async function phone(browser: Browser, method: string, path: string, body?: unknown, from: string = origin) {
  const response = await browser.request(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...(method === 'GET' ? {} : { origin: from }) },
  });
  return { status: response.status, body: (await response.json()) as any };
}

/** A computer: only a token, with no cookie and no origin. */
function computer(server: Server, name = 'Living room PC') {
  const token = randomBytes(32).toString('base64url');
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await server.worker.dispatchFetch(`${origin}/api/computer/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.20' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  return {
    send,
    pair: async () => (await send('POST', 'pairing', { name })).body.code as string,
    finish: (body: object) => send('POST', 'pairing/finish', { ...system, you: null, children: [], changed: [], invitations: [], known: [], timeZone: 'America/Los_Angeles', ...body }),
    sync: (familyId: number, changed: unknown[] = [], rulesVersion = 0) => send('POST', 'sync', { familyId, ...system, changed, rulesVersion }),
  };
}

async function signedIn(server: Server, email: string) {
  const browser = server.browser();
  expect((await browser.email(email)).status).toBe(200);
  return browser;
}

/** Scans, claims and types the digits. */
async function verified(server: Server, adult: Browser, name?: string) {
  const pc = computer(server, name);
  const code = await pc.pair();
  const claimed = await phone(adult, 'POST', `/api/pairing/${code}/claim`);
  expect(claimed.status).toBe(200);
  const answer = await pc.send('POST', 'pairing/digits', { digits: claimed.body.digits });
  expect(answer.status).toBe(200);
  return { pc, code, answer: answer.body };
}

/** Dana's family: Dana, Mia and one computer. */
async function family(server: Server) {
  const dana = await signedIn(server, 'dana@example.test');
  const { pc } = await verified(server, dana);
  const mia = someone('Mia');
  const joined = await pc.finish({ you: someone('Dana'), children: [mia] });
  expect(joined.status).toBe(200);
  const people = joined.body.people as Person[];
  return {
    dana, pc, familyId: joined.body.familyId as number,
    danaId: joined.body.you as number, miaId: people.find((p) => p.playerKey === mia.playerKey)!.id,
  };
}
const linkIn = (text: string) => text.match(/\/invitation#([\w-]+)/)![1]!;

test('a computer starts a family: scan, two digits, match', async () => {
  const server = await start();
  const dana = await signedIn(server, 'dana@example.test');
  const pc = computer(server);
  const code = await pc.pair();
  expect((await pc.send('GET', 'pairing')).body).toEqual({ state: 'waiting' });
  // Digits before a phone shows any are not a try.
  expect((await pc.send('POST', 'pairing/digits', { digits: '00' })).status).toBe(409);
  // Opening the link starts nothing.
  expect((await phone(dana, 'GET', `/api/pairing/${code}`)).body).toEqual({ computer: 'Living room PC', state: 'waiting', digits: null });
  const { digits } = (await phone(dana, 'POST', `/api/pairing/${code}/claim`)).body;
  expect(digits).toMatch(/^\d\d$/);
  // Asked again, the phone gets the same digits, and the computer is never told them.
  expect((await phone(dana, 'POST', `/api/pairing/${code}/claim`)).body.digits).toBe(digits);
  expect((await pc.send('GET', 'pairing')).body).toEqual({ state: 'claimed' });
  expect((await pc.finish({ you: someone('Dana') })).status).toBe(409);

  const right = { you: null, name: '', isAdmin: true, people: [] };
  expect((await pc.send('POST', 'pairing/digits', { digits })).body).toEqual(right);
  expect((await pc.send('POST', 'pairing/digits', { digits })).body).toEqual(right);
  // Until the adult finishes there is no family, so giving up here leaves nothing.
  expect((await phone(dana, 'GET', '/api/family')).body).toBeNull();

  const you = someone('Dana');
  const mia = someone('Mia');
  const joined = await pc.finish({ you, children: [mia] });
  expect(joined.status).toBe(200);
  expect(joined.body.people).toMatchObject([
    { id: joined.body.you, playerKey: you.playerKey, name: 'Dana', isChild: false },
    { playerKey: mia.playerKey, name: 'Mia', isChild: true, kidSafe: true },
  ]);
  expect((await phone(dana, 'GET', '/api/family')).body).toMatchObject({
    isAdmin: true,
    adults: [{ name: 'Dana', you: true, isAdmin: true }],
    children: [{ name: 'Mia', cardCode: null }],
    computers: [{ name: 'Living room PC' }],
  });
});

test('a computer that lost the answer to Finish asks again, and nothing is added twice', async () => {
  const server = await start();
  const dana = await signedIn(server, 'dana@example.test');
  const { pc } = await verified(server, dana);
  const finish = { you: someone('Dana'), children: [someone('Mia')] };
  const first = await pc.finish(finish);
  // Long after the QR code would have run out.
  await queryDatabase(server.database, "UPDATE pairing SET expires_at = expires_at - interval '29 days'");
  const again = await pc.finish(finish);
  expect(again.body).toEqual({ ...first.body, nowMs: expect.any(Number) });
  expect((await phone(dana, 'GET', '/api/family')).body.computers).toHaveLength(1);
});

test('an adult renames people and invites another on the way in, once', async () => {
  const server = await start();
  const { dana, danaId, miaId } = await family(server);
  const { pc } = await verified(server, dana, 'Kitchen laptop');
  const alex = { name: 'Alex', email: 'Alex@example.test', makesAdmin: true };
  const finish = {
    known: [danaId, miaId],
    changed: [{ id: miaId, name: 'Mimi', avatar: '🐳', color: 5 }],
    invitations: [alex, { name: 'Dana', email: 'dana@example.test', makesAdmin: false }],
  };
  const before = server.mails.length;
  const first = await pc.finish(finish);
  expect(first.body).toMatchObject({ notInvited: [], people: [{ name: 'Dana' }, { id: miaId, name: 'Mimi', avatar: '🐳', color: 5 }] });
  expect((await pc.finish(finish)).body).toEqual({ ...first.body, nowMs: expect.any(Number) });
  // Nobody who is in the family already is invited, and nobody twice.
  expect(server.mails.slice(before).map((mail) => mail.To)).toEqual(['alex@example.test']);
  const code = linkIn(server.mails.at(-1)!.TextBody);
  const login = await signedIn(server, 'alex@example.test');
  expect((await phone(login, 'POST', '/api/invitation', { code })).body).toMatchObject({ by: 'Dana', makesAdmin: true });
});

test('one wrong number ends the pairing', async () => {
  const server = await start();
  const dana = await signedIn(server, 'dana@example.test');
  const pc = computer(server);
  const code = await pc.pair();
  const { digits } = (await phone(dana, 'POST', `/api/pairing/${code}/claim`)).body;
  const wrong = String((Number(digits) + 1) % 100).padStart(2, '0');
  expect((await pc.send('POST', 'pairing/digits', { digits: wrong })).body.code).toBe('wrong');
  expect((await pc.send('POST', 'pairing/digits', { digits })).status).toBe(404);
  expect((await phone(dana, 'GET', `/api/pairing/${code}`)).status).toBe(404);
});

test('two tries sent at once are still one try', async () => {
  const server = await start();
  const dana = await signedIn(server, 'dana@example.test');
  const pc = computer(server);
  const { digits } = (await phone(dana, 'POST', `/api/pairing/${await pc.pair()}/claim`)).body;
  const wrong = [1, 2, 3].map((more) => String((Number(digits) + more) % 100).padStart(2, '0'));
  const answers = await Promise.all(wrong.map((guess) => pc.send('POST', 'pairing/digits', { digits: guess })));
  expect(answers.map((answer) => answer.status).sort()).toEqual([403, 404, 404]);
});

test('the first phone to scan keeps the code, and it runs out after 10 minutes', async () => {
  const server = await start();
  const [dana, eve] = [await signedIn(server, 'dana@example.test'), await signedIn(server, 'eve@example.test')];
  const pc = computer(server);
  const code = await pc.pair();
  expect((await phone(eve, 'POST', `/api/pairing/${code}/claim`)).status).toBe(200);
  expect((await phone(dana, 'POST', `/api/pairing/${code}/claim`)).body.code).toBe('taken');
  expect((await phone(dana, 'GET', `/api/pairing/${code}`)).body).not.toHaveProperty('digits');
  await queryDatabase(server.database, "UPDATE pairing SET expires_at = expires_at - interval '10 minutes'");
  expect((await pc.send('GET', 'pairing')).status).toBe(404);
  expect((await phone(eve, 'GET', `/api/pairing/${code}`)).status).toBe(404);
});

test('another computer joins the same family, unless the family changed while it matched', async () => {
  const server = await start();
  const { dana, danaId, miaId, familyId } = await family(server);
  const { pc: laptop, answer } = await verified(server, dana, 'Kitchen laptop');
  expect(answer).toMatchObject({ you: danaId, people: [{ name: 'Dana' }, { name: 'Mia' }] });
  await phone(dana, 'DELETE', `/api/family/children/${miaId}`);
  expect((await laptop.finish({ known: [danaId, miaId] })).body.code).toBe('changed');
  const again = await laptop.send('POST', 'pairing/digits', { digits: '00' });
  expect(again.body.people).toHaveLength(1);
  const joined = await laptop.finish({ known: [danaId] });
  expect(joined.body).toMatchObject({ familyId, you: danaId, people: [{ name: 'Dana' }] });
  expect((await phone(dana, 'GET', '/api/family')).body.computers).toHaveLength(2);
});

test('two computers set up side by side do not add the children twice', async () => {
  const server = await start();
  const dana = await signedIn(server, 'dana@example.test');
  const first = await verified(server, dana, 'Living room PC');
  const second = await verified(server, dana, 'Kitchen laptop');
  // Both were shown no family.
  const finish = () => ({ you: someone('Dana'), children: [someone('Mia')] });
  const answers = await Promise.all([first.pc.finish(finish()), second.pc.finish(finish())]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
  const late = answers[0]!.status === 409 ? first.pc : second.pc;
  // The late one matches again, against the family there now is.
  const shown = (await late.send('POST', 'pairing/digits', { digits: '00' })).body;
  expect(shown.people).toMatchObject([{ id: shown.you, name: 'Dana' }, { name: 'Mia' }]);
  expect((await late.finish({ known: shown.people.map((p: Person) => p.id) })).status).toBe(200);
  expect((await phone(dana, 'GET', '/api/family')).body).toMatchObject({ adults: [{ name: 'Dana' }], children: [{ name: 'Mia' }], computers: [{}, {}] });
});

test('the later avatar wins, and everything else comes from the server', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const { pc: laptop } = await verified(server, dana, 'Kitchen laptop');
  expect((await laptop.finish({ known: [danaId, miaId] })).status).toBe(200);
  const later = Date.now() + 1;
  const change = (avatar: string, lastChangedMs: number) => [{ id: miaId, avatar, color: 1, lastChangedMs, name: 'Hacked' }];
  const mia = (answer: { body: any }) => (answer.body.people as Person[]).find((p) => p.id === miaId)!;
  await new Promise((resolve) => setTimeout(resolve, 20));
  await phone(dana, 'PATCH', `/api/family/people/${miaId}`, { name: 'Mimi' });
  expect(mia(await pc.sync(familyId, change('🦉', later + 5)))).toMatchObject({ avatar: '🦉', name: 'Mimi' });
  expect(mia(await laptop.sync(familyId, change('🐲', later)))).toMatchObject({ avatar: '🦉', lastChangedMs: later + 5 });
  // A clock that runs ahead counts as now, so the next change still beats it.
  const ahead = mia(await pc.sync(familyId, change('🐝', Date.now() + 86_400_000)));
  expect(ahead.avatar).toBe('🐝');
  expect(ahead.lastChangedMs).toBeLessThanOrEqual(Date.now());
});

test('only a removed computer is told to erase itself', async () => {
  const server = await start();
  const { dana, pc, familyId } = await family(server);
  const { computers } = (await phone(dana, 'GET', '/api/family')).body;
  expect((await computer(server).sync(familyId)).body.code).toBe('unknown');
  expect((await pc.sync(familyId + 1)).body.code).toBe('unknown');
  expect((await phone(dana, 'DELETE', `/api/family/computers/${computers[0].id}`)).status).toBe(200);
  const refused = await pc.sync(familyId);
  expect([refused.status, refused.body.code]).toEqual([410, 'removed']);
  expect((await pc.sync(familyId)).status).toBe(410);
  // Nor do the steps of joining let it back in, or tell it who is there.
  expect((await pc.send('POST', 'pairing/digits', { digits: '00' })).body).not.toHaveProperty('people');
  expect((await pc.finish({})).status).toBe(410);
});

test('an invited adult joins once, with any sign-in, and an adult is in one family', async () => {
  const server = await start();
  const { dana, pc, familyId } = await family(server);
  const invite = () => phone(dana, 'POST', '/api/family/invitations', { name: 'Alex', email: 'Alex@Example.test', makesAdmin: false });
  expect((await invite()).status).toBe(201);
  expect((await invite()).status).toBe(201);
  const [first, second] = server.mails.slice(-2);
  expect(second).toMatchObject({ To: 'alex@example.test' });
  const alex = await signedIn(server, 'alex.other@example.test');
  // The second email replaced the first.
  expect((await phone(alex, 'POST', '/api/invitation', { code: linkIn(first!.TextBody) })).status).toBe(404);
  const code = linkIn(second!.TextBody);
  expect((await phone(alex, 'POST', '/api/invitation', { code })).body).toEqual({ by: 'Dana', makesAdmin: false, email: 'alex.other@example.test' });
  expect((await phone(dana, 'POST', '/api/invitation/accept', { code })).body.code).toBe('member');
  const accepted = await Promise.all([1, 2].map(() => phone(alex, 'POST', '/api/invitation/accept', { code })));
  expect(accepted.map((answer) => answer.status).sort()).toEqual([200, 409]);
  expect((await phone(alex, 'GET', '/api/family')).body).toMatchObject({ isAdmin: false, adults: [{ name: 'Dana' }, { name: 'Alex', you: true }] });
  expect((await pc.sync(familyId)).body.people).toHaveLength(3);
  // Alex is no admin.
  expect((await phone(alex, 'POST', '/api/family/invitations', { name: 'Eve', email: 'eve@example.test', makesAdmin: true })).status).toBe(403);
});

/** Alex joins Dana's family. */
async function joinedBy(server: Server, dana: Browser, makesAdmin: boolean, login?: Browser) {
  expect((await phone(dana, 'POST', '/api/family/invitations', { name: 'Alex', email: 'alex@example.test', makesAdmin })).status).toBe(201);
  const { TextBody } = server.mails.at(-1)!;
  const alex = login ?? (await signedIn(server, 'alex@example.test'));
  expect((await phone(alex, 'POST', '/api/invitation/accept', { code: linkIn(TextBody) })).status).toBe(200);
  const { adults } = (await phone(dana, 'GET', '/api/family')).body;
  return { alex, alexId: adults.find((one: { name: string }) => one.name === 'Alex').id as number };
}

test('an invitation whose email can’t be sent is gone, and stops no computer joining', async () => {
  const server = await start();
  const { dana, danaId, miaId } = await family(server);
  server.unreachable.add('alex@example.test');
  const alex = { name: 'Alex', email: 'alex@example.test', makesAdmin: false };
  const refused = await phone(dana, 'POST', '/api/family/invitations', alex);
  expect(refused).toEqual({ status: 502, body: { message: 'The email could not be sent. Try again.' } });
  const invitations = async () => (await phone(dana, 'GET', '/api/family')).body.invitations;
  expect(await invitations()).toEqual([]);
  const { pc } = await verified(server, dana, 'Kitchen laptop');
  const sam = { name: 'Sam', email: 'sam@example.test', makesAdmin: false };
  const joined = await pc.finish({ known: [danaId, miaId], invitations: [alex, sam] });
  expect(joined).toMatchObject({ status: 200, body: { notInvited: ['Alex'] } });
  expect(await invitations()).toEqual([{ name: 'Sam', email: 'sam@example.test' }]);
});

test('a full family still syncs, and refuses anyone more', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const alex = await signedIn(server, 'alex@example.test');
  await phone(dana, 'POST', '/api/family/invitations', { name: 'Alex', email: 'alex@example.test', makesAdmin: false });
  const code = linkIn(server.mails.at(-1)!.TextBody);
  let known = [danaId, miaId];
  while (known.length < 100) {
    const { pc: another } = await verified(server, dana, 'Another');
    const joined = await another.finish({ known, children: Array.from({ length: Math.min(20, 100 - known.length) }, () => someone('Sam')) });
    known = (joined.body.people as Person[]).map((p) => p.id);
  }
  expect((await phone(dana, 'POST', '/api/family/children', { name: 'Leo' })).body.code).toBe('full');
  expect((await phone(dana, 'POST', '/api/family/invitations', { name: 'Eve', email: 'eve@example.test', makesAdmin: false })).body.code).toBe('full');
  expect((await phone(alex, 'POST', '/api/invitation/accept', { code })).body.code).toBe('full');
  expect((await phone(alex, 'GET', '/api/family')).body).toBeNull();
  const { people } = (await pc.sync(familyId)).body;
  expect((await pc.sync(familyId, people)).body.people).toHaveLength(100);
  // One too many children is not joined, and the same computer can match again.
  const { pc: late } = await verified(server, dana, 'Late');
  expect((await late.finish({ known, children: [someone('Leo')] })).body.code).toBe('full');
  expect((await late.finish({ known })).status).toBe(200);
  // Room again, and the invitation still works.
  await phone(dana, 'DELETE', `/api/family/children/${miaId}`);
  expect((await phone(alex, 'POST', '/api/invitation/accept', { code })).status).toBe(200);
});

test('only an admin adds or deletes people', async () => {
  const server = await start();
  const { dana, danaId, miaId } = await family(server);
  const { alex, alexId } = await joinedBy(server, dana, false);
  expect((await phone(alex, 'POST', '/api/family/children', { name: 'Leo' })).status).toBe(403);
  expect((await phone(alex, 'DELETE', `/api/family/children/${miaId}`)).status).toBe(403);
  expect((await phone(alex, 'DELETE', `/api/family/adults/${danaId}`)).status).toBe(403);
  // Nor by joining a computer, which Alex may otherwise do.
  const { pc, answer } = await verified(server, alex, 'Alex’s laptop');
  expect(answer.isAdmin).toBe(false);
  const known = [danaId, miaId, alexId];
  expect((await pc.finish({ known, children: [someone('Leo')] })).body.code).toBe('admin');
  expect((await pc.finish({ known, invitations: [{ name: 'Eve', email: 'eve@example.test', makesAdmin: false }] })).body.code).toBe('admin');
  expect((await pc.finish({ known })).status).toBe(200);
  expect((await phone(dana, 'POST', '/api/family/children', { name: 'Leo' })).status).toBe(201);
});

test('a removed adult is deleted and leaves the family, and can be invited again', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const { alex, alexId } = await joinedBy(server, dana, false);
  expect((await phone(dana, 'DELETE', `/api/family/adults/${danaId}`)).status).toBe(409);
  expect((await phone(dana, 'DELETE', `/api/family/adults/${miaId}`)).status).toBe(404);
  expect((await phone(dana, 'DELETE', `/api/family/adults/${alexId}`)).status).toBe(200);
  expect((await phone(alex, 'GET', '/api/family')).body).toBeNull();
  expect((await pc.sync(familyId)).body.people).toMatchObject([{ name: 'Dana' }, { name: 'Mia' }]);
  await joinedBy(server, dana, false, alex);
});

test('two admins removing each other leaves one', async () => {
  const server = await start();
  const { dana, danaId } = await family(server);
  const { alex, alexId } = await joinedBy(server, dana, true);
  const answers = await Promise.all([
    phone(dana, 'DELETE', `/api/family/adults/${alexId}`),
    phone(alex, 'DELETE', `/api/family/adults/${danaId}`),
  ]);
  expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
  const left = (await phone(answers[0]!.status === 200 ? dana : alex, 'GET', '/api/family')).body;
  expect(left).toMatchObject({ isAdmin: true, adults: [{ you: true }] });
});

test('an adult Postgres has and the family lacks is added when a page loads', async () => {
  const server = await start();
  const { dana } = await family(server);
  const alex = await signedIn(server, 'alex@example.test');
  // As if the Worker had stopped between the two databases.
  await queryDatabase(server.database, `INSERT INTO adult (family_id, user_id, name, is_admin) SELECT 1, id, 'Alex', false FROM "user" WHERE email = 'alex@example.test'`);
  expect((await phone(alex, 'GET', '/api/family')).body.adults).toHaveLength(2);
  expect((await phone(dana, 'GET', '/api/family')).body.adults).toHaveLength(2);
});

test('a child asks for people to be added, and only an admin answers', async () => {
  const server = await start();
  const { dana, pc, familyId } = await family(server);
  const ask = (name: string, email?: string) => pc.send('POST', 'requests', { familyId, name, email });
  const before = server.mails.length;
  expect((await ask('Leo')).body).toEqual({ ok: true });
  await ask('Leo');
  await ask('Alex', 'alex@example.test');
  // One email for each request, and none to the address a child typed.
  expect(server.mails.slice(before).map((mail) => mail.To)).toEqual(['dana@example.test', 'dana@example.test']);
  const { requests } = (await phone(dana, 'GET', '/api/family')).body;
  expect(requests).toMatchObject([{ name: 'Leo', email: null, computer: 'Living room PC' }, { name: 'Alex', email: 'alex@example.test' }]);
  const answer = (id: number, yes: boolean) => phone(dana, 'POST', `/api/family/requests/${id}`, { yes });
  expect((await answer(requests[0].id, true)).status).toBe(200);
  expect((await answer(requests[0].id, false)).status).toBe(409);
  expect((await answer(requests[1].id, true)).status).toBe(200);
  expect(server.mails.at(-1)).toMatchObject({ To: 'alex@example.test' });
  const after = (await phone(dana, 'GET', '/api/family')).body;
  expect(after).toMatchObject({ requests: [], children: [{ name: 'Mia' }, { name: 'Leo' }], invitations: [{ email: 'alex@example.test' }] });
  for (let n = 0; n < 5; n++) expect((await ask(`Pest ${n}`)).status).toBe(200);
  expect((await ask('One more')).status).toBe(429);
});

test('an adult’s profile opens once, and only from that adult’s phone', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  await phone(dana, 'POST', '/api/family/invitations', { name: 'Alex', email: 'alex@example.test', makesAdmin: true });
  const alex = await signedIn(server, 'alex@example.test');
  await phone(alex, 'POST', '/api/invitation/accept', { code: linkIn(server.mails.findLast((mail) => mail.TextBody.includes('/invitation#'))!.TextBody) });

  expect((await pc.send('POST', 'openings', { familyId, personId: miaId })).status).toBe(404);
  const { code } = (await pc.send('POST', 'openings', { familyId, personId: danaId })).body;
  const check = () => pc.send('POST', 'openings/check', { familyId, code });
  expect((await phone(alex, 'POST', '/api/opening/approve', { code })).status).toBe(404);
  expect((await phone(dana, 'POST', '/api/opening', { code })).body).toEqual({ computer: 'Living room PC' });
  expect((await check()).body).toEqual({ state: 'waiting' });
  expect((await phone(dana, 'POST', '/api/opening/approve', { code })).status).toBe(200);
  expect((await check()).body).toEqual({ state: 'open', personId: danaId });
  expect((await check()).status).toBe(404);
});

test('a new card stops the old one, and only a child has one', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const card = async () => ((await pc.sync(familyId)).body.people as Person[]).find((p) => p.id === miaId)!.cardCode;
  await phone(dana, 'PUT', `/api/family/children/${miaId}/card`);
  const first = await card();
  expect(first).not.toBeNull();
  await phone(dana, 'PUT', `/api/family/children/${miaId}/card`);
  expect(await card()).not.toBe(first);
  await phone(dana, 'DELETE', `/api/family/children/${miaId}/card`);
  expect(await card()).toBeNull();
  expect((await phone(dana, 'PUT', `/api/family/children/${danaId}/card`)).status).toBe(404);
  expect((await phone(dana, 'PATCH', `/api/family/people/${miaId}`, { kidSafe: false })).status).toBe(404);
});

test('a phone’s requests need this origin and a login, and one family never reaches another', async () => {
  const server = await start();
  const { dana, miaId } = await family(server);
  for (const from of ['https://retro.bouncehou.se', 'https://elsewhere.example', ''])
    expect((await phone(dana, 'DELETE', `/api/family/children/${miaId}`, undefined, from)).status).toBe(403);
  const stranger = server.browser();
  expect((await phone(stranger, 'GET', '/api/family')).status).toBe(401);
  expect((await phone(stranger, 'DELETE', `/api/family/children/${miaId}`)).status).toBe(401);
  const eve = await signedIn(server, 'eve@example.test');
  expect((await phone(eve, 'DELETE', `/api/family/children/${miaId}`)).status).toBe(404);
  const { pc } = await verified(server, eve);
  await pc.finish({ you: someone('Eve') });
  expect((await phone(eve, 'DELETE', `/api/family/children/${miaId}`)).status).toBe(404);
  expect((await phone(dana, 'GET', '/api/family')).body.children).toHaveLength(1);
});

test('what is not a name, a look or a key is refused', async () => {
  const server = await start();
  const { dana, pc, familyId, miaId } = await family(server);
  for (const name of ['', '   ', 'x'.repeat(41), 7, null])
    expect((await phone(dana, 'POST', '/api/family/children', { name })).status).toBe(400);
  for (const change of [{ color: -1 }, { color: 0x1000000 }, { avatar: '' }, { lastChangedMs: 1.5 }])
    expect((await pc.sync(familyId, [{ id: miaId, ...look, lastChangedMs: 1, ...change }])).status).toBe(400);
  expect((await pc.send('POST', 'requests', { familyId, name: 'Leo', email: 'a@b.c, d@e.f' })).status).toBe(400);
});

test('an address starts at most 10 pairings a minute', async () => {
  const server = await start();
  const codes: number[] = [];
  for (let n = 0; n < 11; n++) codes.push((await computer(server).send('POST', 'pairing', { name: 'PC' })).status);
  expect(codes).toEqual([...Array(10).fill(201), 429]);
});

test('a computer hears the server’s time and the family’s time zone, which is UTC if it sent none that is one', async () => {
  const server = await start();
  const { pc, familyId } = await family(server);
  const before = Date.now();
  const { body } = await pc.sync(familyId);
  expect(body.timeZones).toEqual([{ fromMs: 0, name: 'America/Los_Angeles' }]);
  expect(body.nowMs).toBeGreaterThanOrEqual(before - 1000);
  expect(body.nowMs).toBeLessThanOrEqual(Date.now() + 1000);
  const eve = await signedIn(server, 'eve@example.test');
  const { pc: laptop } = await verified(server, eve, 'Laptop');
  expect((await laptop.finish({ you: someone('Eve'), timeZone: 'Mars/Olympus' })).body.timeZones).toEqual([{ fromMs: 0, name: 'UTC' }]);
});

test('a computer sends a child’s visits and reads them back, and one that makes no sense holds up nothing', async () => {
  const server = await start();
  const { pc, familyId, miaId } = await family(server);
  const post = (path: string, body: object) => pc.send('POST', path, { familyId, ...body });
  const lastMs = Date.now();
  // As long as a URL and a title get, in the largest batch.
  const visits = Array.from({ length: 499 }, (_, n) => ({
    id: n + 1, personId: miaId, startedMs: lastMs - 60_000, lastMs, activeMs: 50_000, unsharedMs: 50_000, activityId: null, candyMs: 0, activityMs: 0,
    site: 'poki.com', url: `https://poki.com/${n}?${'x'.repeat(2000)}`, title: '🦊'.repeat(300),
  }));
  const wrong = { ...visits[0], id: 600, activeMs: 70_000 };
  await post('history', { visits: [{ ...visits[0], id: 601, url: 'javascript:alert(1)' }] });
  expect((await post('history/read', { personId: miaId })).body.visits).toEqual([]);
  expect(await post('history', { visits: [wrong, ...visits] })).toEqual({ status: 200, body: { ok: true } });
  const first = await post('history/read', { personId: miaId });
  expect(first.body.visits).toHaveLength(100);
  expect(first.body.visits[0]).toMatchObject({ visitId: 499, site: { domain: 'poki.com' }, title: '🦊'.repeat(300) });
  const next = await post('history/read', { personId: miaId, before: first.body.before, site: first.body.visits[0].site.id });
  expect(next.body.visits[0].visitId).toBe(399);
  expect((await post('history', { visits: [...visits, wrong, wrong] })).status).toBe(400);
  expect((await post('history/read', { personId: 9999 })).status).toBe(404);
});

test('any adult of the family reads a child’s history and sets the time zone, and nobody else does', async () => {
  const server = await start();
  const { dana, pc, familyId, miaId, danaId } = await family(server);
  const lastMs = Date.now();
  const visit = (id: number) => ({
    id, personId: miaId, startedMs: lastMs - 60_000, lastMs, activeMs: 50_000, unsharedMs: 50_000, activityId: null, candyMs: 0, activityMs: 0, site: 'poki.com', url: 'https://poki.com/t', title: 'Tetris',
  });
  await pc.send('POST', 'history', { familyId, visits: Array.from({ length: 101 }, (_, n) => visit(n + 1)) });
  const get = (browser: Browser, what: string, of = miaId) => phone(browser, 'GET', `/api/family/children/${of}/${what}`);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const range = `from=${day(lastMs - 2 * 86_400_000)}&to=${day(lastMs + 86_400_000)}`;
  const sites = await get(dana, `sites?${range}`);
  expect(sites.body).toMatchObject({ totalMs: 101 * 50_000, sites: [{ domain: 'poki.com', visits: 101 }] });
  expect((await get(dana, `hours?${range}`)).body.length).toBeGreaterThan(0);
  const first = await get(dana, `visits?site=${sites.body.sites[0].id}`);
  expect(first.body.visits).toHaveLength(100);
  const { startedMs, deviceId, visitId } = first.body.before;
  expect((await get(dana, `visits?before=${startedMs}.${deviceId}.${visitId}`)).body).toMatchObject({ visits: [{ visitId: 1 }], before: null });
  for (const wrong of ['sites', 'sites?from=2026-02-30&to=2026-03-01', 'sites?from=2026-03-02&to=2026-03-01', 'hours?from=2026-01-01&to=2026-03-01', 'visits?before=1.2', 'visits?site=x'])
    expect((await get(dana, wrong)).status, wrong).toBe(400);
  expect((await get(dana, 'visits', danaId)).status).toBe(404);

  expect((await phone(dana, 'PUT', '/api/family/time-zone', { name: 'Europe/Paris' })).status).toBe(200);
  expect((await phone(dana, 'PUT', '/api/family/time-zone', { name: 'Mars/Olympus' })).status).toBe(400);
  expect((await phone(dana, 'GET', '/api/family')).body.timeZones).toEqual([{ fromMs: 0, name: 'Europe/Paris' }]);

  const eve = await signedIn(server, 'eve@example.test');
  const { pc: laptop } = await verified(server, eve, 'Laptop');
  await laptop.finish({ you: someone('Eve') });
  // Eve's own family has no such child.
  expect((await get(eve, 'visits')).status).toBe(404);
  expect((await get(server.browser(), 'visits')).status).toBe(401);
});

test('any adult says what the children may open, and the computer hears it once', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  // Not an admin.
  await phone(dana, 'POST', '/api/family/invitations', { name: 'Alex', email: 'alex@example.test', makesAdmin: false });
  const alex = await signedIn(server, 'alex@example.test');
  const { TextBody } = server.mails.findLast((mail) => mail.TextBody.includes('/invitation#'))!;
  expect((await phone(alex, 'POST', '/api/invitation/accept', { code: linkIn(TextBody) })).status).toBe(200);
  const activity = { name: 'Poki', startUrl: 'https://poki.com/en', places: ['https://www.poki.com/', 'games.example'], isCandy: true, children: [miaId] };
  const made = await phone(alex, 'POST', '/api/family/activities', activity);
  expect(made.status).toBe(200);
  expect((await phone(alex, 'PUT', '/api/family/blocks', { personId: null, place: 'roblox.com', message: 'Ask me first.' })).status).toBe(200);
  expect((await phone(alex, 'PATCH', `/api/family/people/${miaId}`, { mode: 1 })).status).toBe(200);
  const { body } = await pc.sync(familyId);
  expect((body.people as { id: number; mode: number | null }[]).find((one) => one.id === miaId)!.mode).toBe(1);
  expect(body.rules).toMatchObject({ version: 2, activities: [{ id: made.body.id, places: ['games.example', 'poki.com'], children: [miaId] }], blocks: [{ place: 'roblox.com', personId: null }] });
  expect((await pc.sync(familyId, [], 2)).body.rules).toBeNull();
  // A computer's copy also has the limits, and the children's favorites and asks.
  const { used, ...limits } = (await phone(dana, 'GET', '/api/family/limits')).body;
  expect(used).toEqual([]);
  expect(body.rules).toEqual({ ...(await phone(dana, 'GET', '/api/family/rules')).body, ...limits, favorites: [], asks: [], timeAsks: [] });

  for (const bad of [{ places: [] }, { places: ['a word'] }, { startUrl: 'javascript:alert(1)' }, { name: '' }, { children: 'all' }, { isCandy: 1 }])
    expect((await phone(dana, 'PUT', `/api/family/activities/${made.body.id}`, { ...activity, ...bad })).status).toBe(400);
  expect((await phone(dana, 'PUT', '/api/family/blocks', { personId: danaId, place: 'x.example', message: null })).status).toBe(404);
  expect((await phone(dana, 'PATCH', `/api/family/people/${miaId}`, { mode: 3 })).status).toBe(400);
  expect((await phone(dana, 'DELETE', `/api/family/activities/${made.body.id}`)).status).toBe(200);
  expect((await phone(dana, 'DELETE', `/api/family/blocks/${body.rules.blocks[0].id}`)).status).toBe(200);
  expect((await phone(dana, 'GET', '/api/family/rules')).body).toEqual({ version: 4, activities: [], blocks: [] });
});

test('any adult limits the children’s time, and a limit that makes no sense is refused', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const day = { personId: null, kind: 1, activityId: null, amounts: { schoolMs: 3_600_000, weekendMs: null } };
  const night = { from: 480, until: 1140 };
  const bedtime = { personId: miaId, nights: { school: night, weekend: null } };
  expect((await phone(dana, 'PUT', '/api/family/limits', day)).status).toBe(200);
  expect((await phone(dana, 'PUT', '/api/family/bedtimes', bedtime)).status).toBe(200);
  expect((await phone(dana, 'PUT', '/api/family/weekend', { days: 96 })).status).toBe(200);
  const given = await phone(dana, 'POST', `/api/family/children/${miaId}/time`, { minutes: 15 });
  expect(given.status).toBe(200);
  expect((await pc.sync(familyId)).body).toMatchObject({
    counted: [],
    rules: {
      limits: [{ personId: null, kind: 1, activityId: null, schoolMs: 3_600_000, weekendMs: null }], bedtimes: [{ personId: miaId, school: night, weekend: null }],
      weekend: 96, extra: [{ personId: miaId, untilMs: given.body.untilMs }],
    },
  });
  for (const bad of [{ kind: 4 }, { kind: 3 }, { activityId: 1 }, { amounts: {} }, { amounts: { schoolMs: -1, weekendMs: null } }, { personId: undefined }])
    expect((await phone(dana, 'PUT', '/api/family/limits', { ...day, ...bad })).status).toBe(400);
  for (const school of [{ from: 480, until: 480 }, { from: 0, until: 1441 }, 480])
    expect((await phone(dana, 'PUT', '/api/family/bedtimes', { ...bedtime, nights: { school, weekend: null } })).status).toBe(400);
  expect((await phone(dana, 'PUT', '/api/family/weekend', { days: 128 })).status).toBe(400);
  expect((await phone(dana, 'POST', `/api/family/children/${miaId}/time`, { minutes: 20 })).status).toBe(400);
  expect((await phone(dana, 'POST', `/api/family/children/${danaId}/time`, { minutes: 15 })).status).toBe(404);
  const more = await phone(dana, 'POST', `/api/family/children/${miaId}/time`, { minutes: 15 });
  expect((await phone(dana, 'GET', '/api/family')).body.children).toMatchObject([{ id: miaId, extraUntilMs: more.body.untilMs }]);
  expect((await phone(dana, 'PUT', '/api/family/limits', { ...day, amounts: null })).status).toBe(200);
  expect((await phone(dana, 'GET', '/api/family/limits')).body).toMatchObject({ limits: [] });
});

test('a computer sends what it blocked and what a child asks for, and one that makes no sense holds up nothing', async () => {
  const server = await start();
  const { pc, familyId, danaId, miaId } = await family(server);
  const blocked = { id: 1, personId: miaId, blockedMs: Date.now(), site: 'roblox.com', url: 'https://roblox.com/', activityId: null, reason: 1, blockId: null, times: 1 };
  const send = (blocked: unknown[]) => pc.send('POST', 'blocked', { familyId, blocked });
  expect((await send([blocked, { ...blocked, id: 2, url: 'javascript:alert(1)' }, { ...blocked, id: 3, reason: 4 }, null])).status).toBe(200);
  const ask = (change: object) => pc.send('POST', 'asks', { familyId, personId: miaId, site: 'roblox.com', url: 'https://roblox.com/', activityId: null, blockIds: [], ...change });
  expect((await ask({})).status).toBe(200);
  expect((await ask({ url: 'javascript:alert(1)' })).status).toBe(400);
  expect((await ask({ personId: danaId })).status).toBe(404);
  for (let n = 1; n < 10; n++) expect((await ask({ url: `https://roblox.com/${n}` })).status).toBe(200);
  expect((await ask({ url: 'https://roblox.com/10' })).status).toBe(429);
});

test('every adult hears which site a child asks for, never the page, and any of them answers', async () => {
  const server = await start();
  const { dana, pc, familyId, miaId } = await family(server);
  await phone(dana, 'POST', '/api/family/invitations', { name: 'Alex', email: 'alex@example.test', makesAdmin: false });
  const alex = await signedIn(server, 'alex@example.test');
  const { TextBody } = server.mails.findLast((mail) => mail.TextBody.includes('/invitation#'))!;
  expect((await phone(alex, 'POST', '/api/invitation/accept', { code: linkIn(TextBody) })).status).toBe(200);
  await phone(dana, 'PATCH', `/api/family/people/${miaId}`, { mode: 1 });

  const before = server.mails.length;
  const ask = (url: string) => pc.send('POST', 'asks', { familyId, personId: miaId, site: 'roblox.com', url, activityId: null, blockIds: [] });
  expect((await ask('https://roblox.com/games/1')).status).toBe(200);
  expect((await ask('https://roblox.com/games/2')).status).toBe(200);
  const mails = server.mails.slice(before);
  expect(mails.map((mail) => mail.To).sort()).toEqual([expect.stringContaining('alex@example.test'), expect.stringContaining('dana@example.test')]);
  for (const mail of mails) {
    expect(mail.TextBody).toContain('Mia asked to open roblox.com');
    expect(mail.Subject).not.toMatch(/roblox/i);
    expect(JSON.stringify(mail)).not.toContain('games/1');
  }

  const { asks } = (await phone(alex, 'GET', '/api/family')).body;
  expect(asks).toMatchObject([{ childId: miaId, url: 'https://roblox.com/games/1' }, { childId: miaId, url: 'https://roblox.com/games/2' }]);
  const answer = (browser: Browser, n: number, body: unknown) => phone(browser, 'POST', `/api/family/asks/${asks[n].id}`, body);
  const yes = { yes: true, alone: false, place: 'roblox.com/games', also: [], everyone: false, join: false };
  expect((await answer(alex, 0, { ...yes, place: 'a word' })).status).toBe(400);
  const eve = await signedIn(server, 'eve@example.test');
  expect((await answer(eve, 0, yes)).status).toBeGreaterThanOrEqual(400);
  expect((await answer(alex, 0, yes)).status).toBe(200);
  expect((await answer(dana, 0, yes)).status).toBeGreaterThanOrEqual(400);
  expect((await answer(dana, 1, { yes: false, message: 'After homework.' })).status).toBe(200);
  expect((await phone(dana, 'GET', '/api/family')).body.asks).toEqual([]);
  expect((await pc.sync(familyId)).body.rules.activities).toMatchObject([{ places: ['roblox.com/games'], children: [miaId] }]);
});

test('every adult hears that a child asks for more time, 3 times a day, and any of them answers', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const ask = (personId = miaId) => pc.send('POST', 'time-asks', { familyId, personId });
  expect((await ask(danaId)).status).toBe(404);
  const eve = await signedIn(server, 'eve@example.test');
  const mails = () => server.mails.filter((mail) => mail.Subject.includes('asked for more time'));
  const waiting = async () => (await phone(dana, 'GET', '/api/family')).body.timeAsks;
  const answer = (id: number, body: unknown, browser = dana) => phone(browser, 'POST', `/api/family/time-asks/${id}`, body);
  for (let n = 1; n <= 4; n++) {
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    expect(mails()).toHaveLength(Math.min(n, 3));
    const [{ id, childId }] = await waiting();
    expect(childId).toBe(miaId);
    expect((await answer(id, { yes: true, minutes: 20 })).status).toBe(400);
    expect((await answer(id, { yes: true, minutes: 15 }, eve)).status).toBeGreaterThanOrEqual(400);
    expect((await answer(id, n === 4 ? { yes: true, minutes: 15 } : { yes: false, message: 'Dinner first.' })).status).toBe(200);
    expect((await answer(id, { yes: false, message: null })).status).toBe(409);
  }
  expect(mails()[0]).toMatchObject({ Subject: expect.not.stringContaining('Mia'), TextBody: expect.stringContaining('Mia asked for more time') });
  expect(await waiting()).toEqual([]);
  expect((await pc.sync(familyId)).body.rules).toMatchObject({ extra: [{ personId: miaId }], timeAsks: [{ personId: miaId, isAllowed: true }] });
});

test('an adult reads what was blocked, and moves a child to Playroom with what they keep', async () => {
  const server = await start();
  const { dana, pc, familyId, danaId, miaId } = await family(server);
  const one = { id: 1, personId: miaId, blockedMs: Date.now(), site: 'roblox.com', url: 'https://roblox.com/', activityId: null, reason: 3, blockId: null, times: 2 };
  await pc.send('POST', 'blocked', { familyId, blocked: [one] });
  const path = `/api/family/children/${miaId}`;
  const read = await phone(dana, 'GET', `${path}/blocked`);
  expect(read.body).toMatchObject({ blocked: [{ site: 'roblox.com', url: 'https://roblox.com/', reason: 3, times: 2 }], before: null });
  const { blockedMs, deviceId, blockedId } = read.body.blocked[0];
  expect((await phone(dana, 'GET', `${path}/blocked?before=${blockedMs}.${deviceId}.${blockedId}`)).body.blocked).toEqual([]);
  expect((await phone(dana, 'GET', `${path}/favorites`)).body).toEqual([]);
  const eve = await signedIn(server, 'eve@example.test');
  for (const part of ['blocked', 'favorites']) expect((await phone(eve, 'GET', `${path}/${part}`)).status).toBe(404);

  const activities = [{ name: 'Poki', startUrl: 'https://poki.com/', places: ['poki.com'], isCandy: true, children: [miaId] }];
  expect((await phone(dana, 'POST', `/api/family/children/${danaId}/playroom`, { activities })).status).toBe(404);
  expect((await phone(dana, 'POST', `${path}/playroom`, { activities })).status).toBe(200);
  const { body } = await pc.sync(familyId);
  expect((body.people as { id: number; mode: number | null }[]).find(({ id }) => id === miaId)!.mode).toBe(1);
  expect(body.rules.activities).toMatchObject([{ name: 'Poki', children: [miaId] }]);
});

test('a computer stars a page for a child, and reads what was blocked for them', async () => {
  const server = await start();
  const { pc, familyId, danaId, miaId } = await family(server);
  const star = (change: object) =>
    pc.send('POST', 'favorites', { familyId, personId: miaId, site: 'poki.com', url: 'https://poki.com/en', title: 'Poki', isStarred: true, ...change });
  expect((await star({})).status).toBe(200);
  expect((await star({ url: 'javascript:alert(1)' })).status).toBe(400);
  expect((await star({ isStarred: 1 })).status).toBe(400);
  expect((await star({ personId: danaId })).status).toBe(404);
  const { rules } = (await pc.sync(familyId)).body;
  expect(rules).toMatchObject({ favorites: [{ personId: miaId, url: 'https://poki.com/en', title: 'Poki' }], asks: [] });
  expect((await star({ isStarred: false })).status).toBe(200);
  expect((await pc.sync(familyId, [], rules.version)).body.rules.favorites).toEqual([]);

  const blocked = { id: 1, personId: miaId, blockedMs: Date.now(), site: 'roblox.com', url: 'https://roblox.com/', activityId: null, reason: 1, blockId: null, times: 1 };
  await pc.send('POST', 'blocked', { familyId, blocked: [blocked] });
  const read = (personId: number, before: unknown = null) => pc.send('POST', 'blocked/read', { familyId, personId, before });
  const { body } = await read(miaId);
  expect(body).toMatchObject({ blocked: [{ url: 'https://roblox.com/', reason: 1 }], before: null });
  expect((await read(miaId, body.blocked[0])).body.blocked).toEqual([]);
  expect((await read(danaId)).status).toBe(404);
});
