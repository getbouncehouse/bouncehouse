// A family's routes: a computer's, under /api/computer, and an adult's phone's.
// Postgres knows who is in which family, and the family's own object the rest.
// No transaction covers both, so Postgres goes first and what follows it can
// be repeated: by the computer asking again, or by an adult's next page.
import { MOST_WAITING, type Answer } from './asks.ts';
import { createHash, randomInt } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { EmailSender } from 'pgstencil/email';
import { connectDatabase } from 'pgstencil/postgres';
import { MOST_PEOPLE, randomCode, type Adult, type Dates, type NewPerson, type Sync } from './family.ts';
import { DAY_MS } from './family-time.ts';
import { askEmail, invitationEmail, requestEmail, timeAskEmail } from './family-emails.ts';
import type { RemoteFamily } from './family-object.ts';
import { MOST_FAVORITES, REASON, type SentBlocked, type SentVisit, type VisitKey } from './history.ts';
import { GIVEN, KIND, NIGHT_MINUTES, type Amounts, type LimitOf, type Night, type Nights } from './limits.ts';
import { placeOf } from './place.ts';
import type { TimeAnswer } from './time-asks.ts';
import { MODE, MOST_ACTIVITIES, MOST_BLOCKS, MOST_PLACES, type Mode, type NewActivity, type NewBlock } from './rules.ts';

export interface FamilyServices {
  origin: string;
  databaseUrl: string;
  email: EmailSender;
  emailFrom: string;
  family(id: number): RemoteFamily;
  /** Who is signed in, by the request's cookie. */
  user(): Promise<{ id: string; email: string } | null>;
  /** Whether this address may start another pairing now. */
  mayPair(): Promise<boolean>;
}

interface Member extends Adult {
  familyId: number;
  isAdmin: boolean;
}
type Db = Kysely<unknown> | Transaction<unknown>;
type Vars = { Variables: { services: FamilyServices; db: Kysely<unknown> } };
type Ctx = Context<Vars>;

/** What a list of a family's people may hold: a few more, since two people added at once can both find the last place. */
const MOST_LISTED = MOST_PEOPLE + 20;

/** Days a report may span: all that is kept. */
const MOST_DAYS = 400;
/** Days a report by hour may span. */
const MOST_DAYS_BY_HOUR = 31;
/** Visits a computer may send at once. */
const MOST_VISITS = 500;

/** A refusal, with a message that can be shown as it is. */
class Refused extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 502,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

// --- What a request may hold -------------------------------------------------

type Body = Record<string, unknown>;
const bad = () => new Refused(400, 'That did not work. Try again.');

async function body(c: Ctx): Promise<Body> {
  const value: unknown = await c.req.json().catch(() => null);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad();
  return value as Body;
}
function words(value: unknown, most: number): string {
  if (typeof value !== 'string') throw bad();
  // No control or direction-changing characters: names go in emails and on other people's screens.
  const text = value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
  if (!text || [...text].length > most) throw bad();
  return text;
}
const nameOf = (value: unknown) => words(value, 40);
function number(value: unknown, least = 1, most = 2 ** 31 - 1): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least || value > most) throw bad();
  return value;
}
function list<T>(value: unknown, most: number, each: (one: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > most) throw bad();
  return value.map(each);
}
/** Exactly this many bytes, in base64url. */
function bytes(value: unknown, length: number): string {
  if (typeof value !== 'string' || Buffer.from(value, 'base64url').length !== length || !/^[\w-]+$/.test(value)) throw bad();
  return Buffer.from(value, 'base64url').toString('base64url');
}
function address(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(value.trim()))
    throw new Refused(400, 'Check the email address.');
  return value.trim().toLowerCase();
}
const object = (value: unknown) => {
  if (typeof value !== 'object' || value === null) throw bad();
  return value as Body;
};
const look = (value: Body) => ({ avatar: words(value.avatar, 16), color: number(value.color, 0, 0xffffff) });
function person(value: unknown): NewPerson {
  const one = object(value);
  return { playerKey: bytes(one.playerKey, 16), name: nameOf(one.name), ...look(one) };
}
const moment = (value: unknown) => number(value, 0, Number.MAX_SAFE_INTEGER);
/** As a page gave it, with nothing trimmed. */
function text(value: unknown, most: number): string {
  if (typeof value !== 'string' || !value || value.length > most) throw bad();
  return value;
}
const siteOf = (value: unknown) => text(value, 255);
/** An adult's page links to it. */
function urlOf(value: unknown): string {
  const url = text(value, 4096);
  if (!/^https?:\/\//.test(url)) throw bad();
  return url;
}
const maybe = <T>(value: unknown, read: (value: unknown) => T) => (value === null || value === undefined ? null : read(value));
/** For what may be null, and may not be left out. */
const orNull = <T>(value: unknown, read: (value: unknown) => T) => (value === null ? null : read(value));
/** Null for one that makes no sense: refusing it would hold up every other visit, each time it is sent. */
function sentVisit(value: unknown): SentVisit | null {
  try {
    const one = object(value);
    const visit = {
      id: moment(one.id), personId: number(one.personId), startedMs: moment(one.startedMs), lastMs: moment(one.lastMs),
      activeMs: moment(one.activeMs), unsharedMs: moment(one.unsharedMs),
      activityId: orNull(one.activityId, (id) => number(id)), candyMs: moment(one.candyMs), activityMs: moment(one.activityMs),
      site: siteOf(one.site), url: maybe(one.url, urlOf), title: maybe(one.title, (title) => text(title, 1024)),
    };
    return Math.max(visit.unsharedMs, visit.candyMs, visit.activityMs) <= visit.activeMs && visit.activeMs <= visit.lastMs - visit.startedMs ? visit : null;
  } catch {
    return null;
  }
}
/** Null for one that makes no sense, as with a visit. */
function sentBlocked(value: unknown): SentBlocked | null {
  try {
    const one = object(value);
    const reason = Object.values(REASON).find((reason) => reason === one.reason);
    const rule = (id: unknown) => (id === null ? null : number(id));
    if (!reason) return null;
    return {
      id: moment(one.id), personId: number(one.personId), blockedMs: moment(one.blockedMs), site: siteOf(one.site), url: urlOf(one.url),
      activityId: rule(one.activityId), reason, blockId: rule(one.blockId), times: number(one.times),
    };
  } catch {
    return null;
  }
}
/** What an adult writes to a child. */
const note = (value: unknown) => (value === null ? null : words(value, 200));
function askAnswer(input: Body): Answer {
  if (input.yes === false) return { yes: false, message: note(input.message) };
  if (input.yes !== true || typeof input.alone !== 'boolean' || typeof input.everyone !== 'boolean' || typeof input.join !== 'boolean') throw bad();
  return { yes: true, alone: input.alone, place: input.place === null ? null : place(input.place), also: list(input.also, 5, place), everyone: input.everyone, join: input.join };
}
function timeAnswer(input: Body): TimeAnswer {
  if (input.yes === false) return { yes: false, message: note(input.message) };
  if (input.yes !== true) throw bad();
  return { yes: true, minutes: minutesGiven(input.minutes) };
}
function visitKey(value: unknown): VisitKey {
  const one = object(value);
  return { startedMs: moment(one.startedMs), deviceId: number(one.deviceId), visitId: moment(one.visitId) };
}
function mode(value: unknown): Mode {
  const found = Object.values(MODE).find((one) => one === value);
  if (!found) throw bad();
  return found;
}
function place(value: unknown): string {
  const found = typeof value === 'string' && value.length <= 2048 ? placeOf(value) : null;
  if (!found) throw new Refused(400, 'Check the address.');
  return found;
}
/** Opened by a child's computer, and linked to on an adult's page. */
function webAddress(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) throw bad();
  place(value);
  return value;
}
function activity(value: Body): NewActivity {
  const places = list(value.places, MOST_PLACES, place);
  if (!places.length || typeof value.isCandy !== 'boolean') throw bad();
  return {
    name: nameOf(value.name), startUrl: webAddress(value.startUrl), places, isCandy: value.isCandy,
    children: value.children === null ? null : list(value.children, MOST_LISTED, (one) => number(one)),
  };
}
function block(value: Body): NewBlock {
  return {
    personId: value.personId === null ? null : number(value.personId),
    place: place(value.place),
    message: note(value.message),
  };
}
/** Which limit, and for whom. */
function limitOf(value: Body): LimitOf {
  const kind = Object.values(KIND).find((kind) => kind === value.kind);
  const activityId = orNull(value.activityId, (id) => number(id));
  if (!kind || (kind === KIND.activity) !== (activityId !== null)) throw bad();
  return { personId: orNull(value.personId, (id) => number(id)), kind, activityId };
}
function amounts(value: unknown): Amounts {
  const one = object(value);
  const amount = (ms: unknown) => orNull(ms, (ms) => number(ms, 0, DAY_MS));
  return { schoolMs: amount(one.schoolMs), weekendMs: amount(one.weekendMs) };
}
function night(value: unknown): Night {
  const one = object(value);
  const from = number(one.from, 0, NIGHT_MINUTES);
  return { from, until: number(one.until, from + 1, NIGHT_MINUTES) };
}
function nights(value: unknown): Nights {
  const one = object(value);
  return { school: orNull(one.school, night), weekend: orNull(one.weekend, night) };
}
function minutesGiven(value: unknown): number {
  const found = GIVEN.find((minutes) => minutes === value);
  if (!found) throw bad();
  return found;
}
/** The family's dates. `most`: how many days they may span. */
function dates(from: unknown, to: unknown, most: number): Dates {
  const [first, last] = [from, to].map((value) => {
    const ms = typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? Date.parse(value) : NaN;
    // February 30 is no date, whatever it parses to.
    if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) throw bad();
    return ms;
  }) as [number, number];
  if (last < first || last - first >= most * DAY_MS) throw bad();
  return { from: from as string, to: to as string };
}
/** A time zone by the name this server has for it. Null for one it doesn't know. */
function timeZone(value: unknown): string | null {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: words(value, 64) }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
const systemOf = (value: Body) => ({ os: words(value.os, 80), version: words(value.version, 40) });
const id = (c: Ctx) => number(Number(c.req.param('id')));

const hash = (code: string) => createHash('sha256').update(Buffer.from(code, 'base64url')).digest();

// --- Who is asking -------------------------------------------------------------

/** The hash of the token a computer sends. Its routes read no cookie, so they need no `Origin`. */
function tokenHash(c: Ctx): Buffer {
  const token = c.req.header('authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
  if (!token) throw new Refused(401, 'This computer is not in a family.', 'unknown');
  return hash(token);
}
function joined<T extends { state: string }>(answer: T): Exclude<T, { state: 'unknown' | 'removed' }> {
  // Only `removed` tells a computer to erase itself.
  if (answer.state === 'removed') throw new Refused(410, 'An adult removed this computer from the family.', 'removed');
  if (answer.state === 'unknown') throw new Refused(401, 'This computer is not in this family.', 'unknown');
  return answer as Exclude<T, { state: 'unknown' | 'removed' }>;
}

async function signedIn(c: Ctx) {
  const user = await c.var.services.user();
  if (!user) throw new Refused(401, 'Sign in first.');
  return user;
}
async function memberOf(db: Db, userId: string): Promise<Member | undefined> {
  const { rows } = await sql<Member>`
    SELECT id, name, family_id AS "familyId", is_admin AS "isAdmin" FROM adult WHERE user_id = ${userId}`.execute(db);
  return rows[0];
}
async function member(c: Ctx): Promise<Member> {
  const found = await memberOf(c.var.db, (await signedIn(c)).id);
  if (!found) throw new Refused(404, 'You are not in a family yet.');
  return found;
}
const onlyAdmins = () => new Refused(403, 'Only an admin of the family can do that.', 'admin');
const full = () => new Refused(409, `That family is full. It can have ${MOST_PEOPLE} people.`, 'full');
async function admin(c: Ctx): Promise<Member> {
  const found = await member(c);
  if (!found.isAdmin) throw onlyAdmins();
  return found;
}
async function adultsOf(db: Db, familyId: number) {
  const { rows } = await sql<Adult & { isAdmin: boolean; email: string }>`
    SELECT a.id, a.name, a.is_admin AS "isAdmin", u.email FROM adult a JOIN "user" u ON u.id = a.user_id
    WHERE a.family_id = ${familyId} ORDER BY a.id`.execute(db);
  return rows;
}
const plain = (adults: Adult[]): Adult[] => adults.map(({ id, name }) => ({ id, name }));
/** Holds off anything else that would put this user in a family, until the transaction ends. */
const lockUser = (db: Db, userId: string) => sql`SELECT 1 FROM "user" WHERE id = ${userId} FOR UPDATE`.execute(db);

/** Their provider's name for someone new, for them to change. Empty: they are asked, not called by their address. */
async function firstName(db: Db, userId: string) {
  const { rows } = await sql<{ name: string }>`SELECT name FROM "user" WHERE id = ${userId}`.execute(db);
  return [...(rows[0]?.name.trim() ?? '')].slice(0, 40).join('');
}

interface Pairing {
  id: string;
  device_name: string;
  user_id: string | null;
  digits: number | null;
  verified: boolean;
  family_id: number | null;
}
const stateOf = (one: Pairing) =>
  one.family_id !== null ? 'joined' : one.verified ? 'verified' : one.digits !== null ? 'claimed' : 'waiting';
async function pairing(db: Db, token: Buffer, lock = false): Promise<Pairing> {
  const { rows } = await sql<Pairing>`
    SELECT id, device_name, user_id, digits, verified, family_id FROM pairing
    WHERE token_hash = ${token} AND expires_at > now() ${lock ? sql`FOR UPDATE` : sql``}`.execute(db);
  if (!rows[0]) throw new Refused(404, 'That code ran out. Show a new QR code on the computer.', 'ended');
  return rows[0];
}

interface Invitee {
  name: string;
  email: string;
  makesAdmin: boolean;
}
function invitee(value: unknown): Invitee {
  const one = object(value);
  if (typeof one.makesAdmin !== 'boolean') throw bad();
  return { name: nameOf(one.name), email: address(one.email), makesAdmin: one.makesAdmin };
}

/** Sends an invitation, or a new link in place of an earlier one to the same address. One that can't be sent is gone. */
async function invite(c: Ctx, by: Member, to: Invitee) {
  const { services, db } = c.var;
  if (!(await services.family(by.familyId).hasRoom())) throw full();
  if (!(await services.family(by.familyId).mayEmail('invitation')))
    throw new Refused(429, 'That’s a lot of invitations for one day. Try again tomorrow.');
  const code = randomCode(32);
  await sql`DELETE FROM invitation WHERE expires_at < now()`.execute(db);
  await sql`
    INSERT INTO invitation (family_id, invited_by, name, email, makes_admin, code_hash, expires_at)
    VALUES (${by.familyId}, ${by.id}, ${to.name}, ${to.email}, ${to.makesAdmin}, ${hash(code)}, now() + interval '7 days')
    ON CONFLICT (family_id, email) DO UPDATE SET invited_by = excluded.invited_by, name = excluded.name,
      makes_admin = excluded.makes_admin, code_hash = excluded.code_hash, expires_at = excluded.expires_at`.execute(db);
  try {
    await services.email.send(
      invitationEmail({ from: services.emailFrom, origin: services.origin, to: to.email, by: by.name, code }),
    );
  } catch {
    await sql`DELETE FROM invitation WHERE family_id = ${by.familyId} AND code_hash = ${hash(code)}`.execute(db);
    throw new Refused(502, 'The email could not be sent. Try again.');
  }
}

// --- The routes ------------------------------------------------------------------

export function familyRoutes(services: (c: Context) => FamilyServices) {
  const app = new Hono<Vars>();
  const [small, history] = [bodyLimit({ maxSize: 64 * 1024 }), bodyLimit({ maxSize: 4 * 1024 * 1024 })];
  app.use('*', (c, next) => (['/api/computer/history', '/api/computer/blocked'].includes(c.req.path) ? history : small)(c, next));
  app.use('*', async (c, next) => {
    const now = services(c);
    // A browser attaches the login to a subdomain's requests too.
    if (c.req.method !== 'GET' && !c.req.path.startsWith('/api/computer/') && c.req.header('origin') !== now.origin)
      throw new Refused(403, 'That did not work. Try again.');
    const db = connectDatabase<unknown>(now.databaseUrl);
    c.set('services', now);
    c.set('db', db);
    try {
      await next();
    } finally {
      await db.destroy();
    }
  });
  app.onError((error, c) =>
    error instanceof Refused
      ? c.json({ message: error.message, ...(error.code ? { code: error.code } : {}) }, error.status)
      : c.json({ message: 'Bounce House is having trouble. Try again in a few minutes.' }, 503),
  );

  // --- A computer, before it is in a family ---

  app.post('/api/computer/pairing', async (c) => {
    const token = tokenHash(c);
    const name = nameOf((await body(c)).name);
    if (!(await c.var.services.mayPair())) throw new Refused(429, 'Too many tries. Wait a minute, then try again.');
    await sql`DELETE FROM pairing WHERE expires_at < now()`.execute(c.var.db);
    await sql`
      INSERT INTO pairing (token_hash, device_name, expires_at) VALUES (${token}, ${name}, now() + interval '10 minutes')
      ON CONFLICT (token_hash) DO NOTHING`.execute(c.var.db);
    return c.json({ code: token.toString('base64url') }, 201);
  });

  /** Never says what the digits are: whoever typed them has seen the phone. */
  app.get('/api/computer/pairing', async (c) => {
    return c.json({ state: stateOf(await pairing(c.var.db, tokenHash(c))) });
  });

  app.delete('/api/computer/pairing', async (c) => {
    await sql`DELETE FROM pairing WHERE token_hash = ${tokenHash(c)} AND family_id IS NULL`.execute(c.var.db);
    return c.json({ ok: true });
  });

  app.post('/api/computer/pairing/digits', async (c) => {
    const token = tokenHash(c);
    const { digits } = await body(c);
    if (typeof digits !== 'string' || !/^\d\d$/.test(digits)) throw bad();
    const claimed = await c.var.db.transaction().execute(async (db) => {
      const found = await pairing(db, token, true);
      if (found.digits === null) throw new Refused(409, 'Scan the QR code with your phone first.', 'waiting');
      // A computer that has joined, and may have been removed since, learns no more here.
      if (found.family_id !== null) throw new Refused(409, 'This computer has already joined.', 'joined');
      // Asked again after a lost answer: the same answer, and no more time.
      if (found.verified) return found;
      if (found.digits !== Number(digits)) {
        await sql`DELETE FROM pairing WHERE id = ${found.id}`.execute(db);
        return null;
      }
      await sql`UPDATE pairing SET verified = true, expires_at = now() + interval '10 minutes' WHERE id = ${found.id}`.execute(db);
      return found;
    });
    if (!claimed) throw new Refused(403, 'That’s not the number. Show a new QR code and scan it again.', 'wrong');
    const you = await memberOf(c.var.db, claimed.user_id!);
    if (!you) return c.json({ you: null, name: await firstName(c.var.db, claimed.user_id!), isAdmin: true, people: [] });
    const people = await c.var.services.family(you.familyId).people(plain(await adultsOf(c.var.db, you.familyId)));
    const yours = people.find((person) => person.adultId === you.id);
    // Removed since Postgres was read. Asked again, it says so too.
    if (!yours) throw new Refused(409, 'Your family has changed. Try again.', 'changed');
    return c.json({ you: yours.id, name: you.name, isAdmin: you.isAdmin, people });
  });

  app.post('/api/computer/pairing/finish', async (c) => {
    const token = tokenHash(c);
    const input = await body(c);
    const system = systemOf(input);
    const you = input.you === null || input.you === undefined ? null : person(input.you);
    const children = list(input.children, 20, person);
    const known = list(input.known, MOST_LISTED, (one) => number(one));
    const changed = list(input.changed, MOST_LISTED, (value) => {
      const one = object(value);
      return { id: number(one.id), name: nameOf(one.name), ...look(one) };
    });
    const invitations = list(input.invitations, 10, invitee);
    const keys = [...children, ...(you ? [you] : [])].map((one) => one.playerKey);
    if (new Set(keys).size !== keys.length) throw bad();
    const { adult, name, isRetry } = await c.var.db.transaction().execute(async (db) => {
      const found = await pairing(db, token, true);
      if (!found.verified) throw new Refused(409, 'Type the number on your phone first.', 'claimed');
      await lockUser(db, found.user_id!);
      let adult = await memberOf(db, found.user_id!);
      // A retry stays with the family it began to join.
      if (found.family_id !== null && adult?.familyId !== found.family_id) throw new Refused(409, 'Your family has changed. Show a new QR code.', 'changed');
      if (!adult) {
        if (!you) throw bad();
        const { rows } = await sql<Member>`
          WITH made AS (INSERT INTO family DEFAULT VALUES RETURNING id)
          INSERT INTO adult (family_id, user_id, name, is_admin) SELECT id, ${found.user_id}, ${you.name}, true FROM made
          RETURNING id, name, family_id AS "familyId", is_admin AS "isAdmin"`.execute(db);
        adult = rows[0]!;
      }
      // A retry was let through the first time.
      if ((children.length || invitations.length) && !adult.isAdmin && found.family_id === null) throw onlyAdmins();
      // Kept, so that a computer that lost the answer can still ask which family this was.
      await sql`UPDATE pairing SET family_id = ${adult.familyId}, expires_at = now() + interval '30 days' WHERE id = ${found.id}`.execute(db);
      return { adult, name: found.device_name, isRetry: found.family_id !== null };
    });
    const answer = await c.var.services.family(adult.familyId).join({
      tokenHash: token.toString('base64url'),
      name,
      ...system,
      adult: { id: adult.id, name: adult.name },
      you,
      children,
      changed,
      known,
      // So that a computer still joins: an adult can change it.
      timeZone: timeZone(input.timeZone) ?? 'UTC',
    });
    if (answer.state === 'changed' || answer.state === 'full') {
      // Not joined after all, so the adult can match again.
      await sql`UPDATE pairing SET family_id = NULL, expires_at = now() + interval '10 minutes' WHERE token_hash = ${token}`.execute(c.var.db);
      throw answer.state === 'full' ? full() : new Refused(409, 'Your family has changed. Match the profiles again.', 'changed');
    }
    const { state: _, ...result } = joined(answer);
    // The computer has joined whatever happens to these: it hears who to invite again.
    const notInvited: string[] = [];
    if (invitations.length && adult.isAdmin) {
      const reached = new Set((await adultsOf(c.var.db, adult.familyId)).map((one) => one.email));
      if (isRetry) {
        // Sent the first time, so another email would only end the link in that one.
        const { rows } = await sql<{ email: string }>`SELECT email FROM invitation WHERE family_id = ${adult.familyId}`.execute(c.var.db);
        for (const { email } of rows) reached.add(email);
      }
      const send = (to: Invitee) => invite(c, adult, to).catch(() => void notInvited.push(to.name));
      await Promise.all(invitations.filter(({ email }) => !reached.has(email)).map(send));
    }
    return c.json({ familyId: adult.familyId, ...result, notInvited });
  });

  // --- A computer in a family. None of these but a request reads Postgres. ---

  const computer = async (c: Ctx) => {
    const token = tokenHash(c).toString('base64url');
    const input = await body(c);
    return { token, input, familyId: number(input.familyId), family: c.var.services.family(number(input.familyId)) };
  };

  app.post('/api/computer/sync', async (c) => {
    const { token, input, family } = await computer(c);
    const changed: Sync['changed'] = list(input.changed, MOST_LISTED, (value) => {
      const one = object(value);
      return { id: number(one.id), ...look(one), lastChangedMs: number(one.lastChangedMs, 0, Number.MAX_SAFE_INTEGER) };
    });
    const { state: _, ...answer } = joined(await family.sync(token, { ...systemOf(input), changed, rulesVersion: number(input.rulesVersion, 0, Number.MAX_SAFE_INTEGER) }));
    return c.json(answer);
  });

  app.post('/api/computer/history', async (c) => {
    const { token, input, family } = await computer(c);
    const visits = list(input.visits, MOST_VISITS, sentVisit).filter((visit) => visit !== null);
    const answer = joined(await family.takeVisits(token, visits));
    if (answer.state === 'notKept') throw new Refused(409, 'This family’s history stays on its computers.', 'notKept');
    return c.json({ ok: true });
  });

  app.post('/api/computer/blocked', async (c) => {
    const { token, input, family } = await computer(c);
    const blocked = list(input.blocked, MOST_VISITS, sentBlocked).filter((one) => one !== null);
    const answer = joined(await family.takeBlocked(token, blocked));
    if (answer.state === 'notKept') throw new Refused(409, 'This family’s history stays on its computers.', 'notKept');
    return c.json({ ok: true });
  });

  app.post('/api/computer/asks', async (c) => {
    const { token, input, family, familyId } = await computer(c);
    const site = siteOf(input.site);
    const answer = joined(await family.askForPage(token, {
      personId: number(input.personId), site, url: urlOf(input.url), activityId: input.activityId === null ? null : number(input.activityId),
      blockIds: list(input.blockIds, MOST_BLOCKS, (id) => number(id)),
    }));
    if (answer.state === 'gone') throw new Refused(404, 'That profile is gone.', 'gone');
    if (answer.state === 'full') throw new Refused(429, `You’ve asked for ${MOST_WAITING} pages. Wait for a grown-up to answer.`);
    // The ask stands without its email: an adult sees it on their page.
    if (answer.notify) {
      const { services } = c.var;
      const { child, computer } = answer.notify;
      await Promise.allSettled(
        (await adultsOf(c.var.db, familyId)).map((to) => services.email.send(askEmail({ from: services.emailFrom, origin: services.origin, to: to.email, child, site, computer }))),
      );
    }
    return c.json({ ok: true });
  });

  app.post('/api/computer/time-asks', async (c) => {
    const { token, input, family, familyId } = await computer(c);
    const answer = joined(await family.askForTime(token, number(input.personId)));
    if (answer.state === 'gone') throw new Refused(404, 'That profile is gone.', 'gone');
    if (answer.notify) {
      const { services } = c.var;
      const { child, computer } = answer.notify;
      await Promise.allSettled(
        (await adultsOf(c.var.db, familyId)).map((to) => services.email.send(timeAskEmail({ from: services.emailFrom, origin: services.origin, to: to.email, child, computer }))),
      );
    }
    return c.json({ ok: true });
  });

  app.post('/api/computer/favorites', async (c) => {
    const { token, input, family } = await computer(c);
    if (typeof input.isStarred !== 'boolean') throw bad();
    const page = { personId: number(input.personId), site: siteOf(input.site), url: urlOf(input.url), title: maybe(input.title, (title) => text(title, 1024)) };
    const { state } = joined(await family.star(token, page, input.isStarred));
    if (state === 'gone') throw new Refused(404, 'That profile is gone.', 'gone');
    if (state === 'full') throw new Refused(409, `You have ${MOST_FAVORITES} favorites. Take a star away first.`);
    return c.json({ ok: true });
  });

  app.post('/api/computer/blocked/read', async (c) => {
    const { token, input, family } = await computer(c);
    const before = maybe(input.before, (value) => {
      const one = object(value);
      return { blockedMs: moment(one.blockedMs), deviceId: number(one.deviceId), blockedId: moment(one.blockedId) };
    });
    const answer = joined(await family.readBlocked(token, number(input.personId), before));
    if (answer.state === 'gone') throw new Refused(404, 'That profile is gone.', 'gone');
    return c.json({ blocked: answer.blocked, before: answer.before });
  });

  app.post('/api/computer/history/read', async (c) => {
    const { token, input, family } = await computer(c);
    const site = input.site === null || input.site === undefined ? null : number(input.site, 1, Number.MAX_SAFE_INTEGER);
    const before = input.before === null || input.before === undefined ? null : visitKey(input.before);
    const answer = joined(await family.readVisits(token, number(input.personId), site, before, input.from === undefined ? null : dates(input.from, input.to, MOST_DAYS)));
    if (answer.state === 'gone') throw new Refused(404, 'That profile is gone.', 'gone');
    return c.json({ time: answer.time, visits: answer.visits, before: answer.before });
  });

  app.post('/api/computer/requests', async (c) => {
    const { token, input, family, familyId } = await computer(c);
    const name = nameOf(input.name);
    const email = input.email === null || input.email === undefined ? null : address(input.email);
    const answer = joined(await family.request(token, name, email));
    if (answer.state === 'full') throw new Refused(429, 'An adult has a few requests to answer first.');
    // The request stands without its email: an admin sees it on their page.
    if (answer.notify) {
      const { services } = c.var;
      const admins = (await adultsOf(c.var.db, familyId)).filter((adult) => adult.isAdmin);
      await Promise.allSettled(
        admins.map((to) =>
          services.email.send(
            requestEmail({ from: services.emailFrom, origin: services.origin, to: to.email, name, email, computer: answer.computer }),
          ),
        ),
      );
    }
    return c.json({ ok: true });
  });

  app.post('/api/computer/openings', async (c) => {
    const { token, input, family } = await computer(c);
    const answer = joined(await family.askToOpen(token, number(input.personId)));
    if (answer.state === 'gone') throw new Refused(404, 'That profile is gone.', 'gone');
    return c.json({ code: answer.code }, 201);
  });

  app.post('/api/computer/openings/check', async (c) => {
    const { token, input, family } = await computer(c);
    const answer = joined(await family.checkOpening(token, bytes(input.code, 16)));
    if (answer.state === 'gone') throw new Refused(404, 'That code ran out.', 'ended');
    return c.json(answer);
  });

  // --- An adult's phone: joining ---

  const claimedBy = (found: Pairing, userId: string) => {
    if (found.user_id !== null && found.user_id !== userId)
      throw new Refused(409, 'That code is already in use. Press Cancel on the computer, then scan the new QR code.', 'taken');
    return {
      computer: found.device_name,
      state: stateOf(found),
      digits: found.digits !== null && !found.verified ? String(found.digits).padStart(2, '0') : null,
    };
  };

  /** Only looks: opening a link starts nothing. */
  app.get('/api/pairing/:code', async (c) => {
    const user = await signedIn(c);
    return c.json(claimedBy(await pairing(c.var.db, Buffer.from(bytes(c.req.param('code'), 32), 'base64url')), user.id));
  });

  app.post('/api/pairing/:code/claim', async (c) => {
    const user = await signedIn(c);
    const token = Buffer.from(bytes(c.req.param('code'), 32), 'base64url');
    const found = await c.var.db.transaction().execute(async (db) => {
      const found = await pairing(db, token, true);
      if (found.user_id !== null) return found;
      const digits = randomInt(100);
      await sql`UPDATE pairing SET user_id = ${user.id}, digits = ${digits} WHERE id = ${found.id}`.execute(db);
      return { ...found, user_id: user.id, digits };
    });
    return c.json(claimedBy(found, user.id));
  });

  // --- An adult's phone: the family ---

  app.get('/api/family', async (c) => {
    const user = await signedIn(c);
    const you = await memberOf(c.var.db, user.id);
    if (!you) return c.json(null);
    const adults = await adultsOf(c.var.db, you.familyId);
    const { people, computers, requests, asks, timeAsks, extra, timeZones, nowMs } = await c.var.services.family(you.familyId).overview(plain(adults));
    const invitations = you.isAdmin
      ? (await sql<{ name: string; email: string }>`
          SELECT name, email FROM invitation WHERE family_id = ${you.familyId} AND expires_at > now() ORDER BY id`.execute(c.var.db)).rows
      : [];
    const admins = new Set(adults.filter((adult) => adult.isAdmin).map((adult) => adult.id));
    return c.json({
      isAdmin: you.isAdmin,
      adults: people
        .filter((one) => one.adultId !== null)
        .map(({ id, name, avatar, color, kidSafe, adultId }) => ({ id, name, avatar, color, kidSafe, you: adultId === you.id, isAdmin: admins.has(adultId!) })),
      children: people
        .filter((one) => one.isChild)
        .map(({ id, name, avatar, color, cardCode, mode }) => ({
          id, name, avatar, color, cardCode, mode,
          // Until when the child has more time. Null: none was given, or it ended.
          extraUntilMs: extra.find((one) => one.personId === id && one.untilMs > nowMs)?.untilMs ?? null,
        })),
      computers,
      timeZones,
      requests: you.isAdmin ? requests : [],
      asks,
      timeAsks,
      invitations,
    });
  });

  const familyOf = (c: Ctx, one: Member) => c.var.services.family(one.familyId);
  const done = (c: Ctx, ok: boolean) => {
    if (!ok) throw new Refused(404, 'That is no longer there.');
    return c.json({ ok: true });
  };

  app.post('/api/family/children', async (c) => {
    const you = await admin(c);
    const input = await body(c);
    const child = await familyOf(c, you).addChild(nameOf(input.name), input.mode === undefined ? undefined : mode(input.mode));
    if (child === null) throw full();
    return c.json({ id: child }, 201);
  });
  app.patch('/api/family/people/:id', async (c) => {
    const you = await member(c);
    const input = await body(c);
    if (input.kidSafe !== undefined && typeof input.kidSafe !== 'boolean') throw bad();
    return done(
      c,
      await familyOf(c, you).edit(id(c), {
        ...(input.name === undefined ? {} : { name: nameOf(input.name) }),
        ...(input.kidSafe === undefined ? {} : { kidSafe: input.kidSafe }),
        ...(input.mode === undefined ? {} : { mode: mode(input.mode) }),
      }),
    );
  });
  app.put('/api/family/children/:id/card', async (c) => done(c, await familyOf(c, await member(c)).setCard(id(c), true)));
  app.delete('/api/family/children/:id/card', async (c) => done(c, await familyOf(c, await member(c)).setCard(id(c), false)));
  app.delete('/api/family/children/:id', async (c) => done(c, await familyOf(c, await admin(c)).removeChild(id(c))));
  app.delete('/api/family/adults/:id', async (c) => {
    const you = await admin(c);
    const family = familyOf(c, you);
    const adultId = (await family.people([])).find((person) => person.id === id(c))?.adultId ?? null;
    if (adultId === null) return done(c, false);
    if (adultId === you.id) throw new Refused(409, 'You can’t remove yourself. Another admin can.');
    await c.var.db.transaction().execute(async (db) => {
      // One at a time, so that two admins removing each other leaves one.
      await sql`SELECT 1 FROM family WHERE id = ${you.familyId} FOR UPDATE`.execute(db);
      const { rows } = await sql`SELECT 1 FROM adult WHERE id = ${you.id} AND is_admin`.execute(db);
      if (!rows.length) throw onlyAdmins();
      await sql`DELETE FROM adult WHERE id = ${adultId} AND family_id = ${you.familyId}`.execute(db);
    });
    // Should this fail, they are still listed, and removing them again finishes.
    return done(c, await family.removeAdult(adultId));
  });
  app.put('/api/family/time-zone', async (c) => {
    const you = await member(c);
    const name = timeZone((await body(c)).name);
    if (!name) throw bad();
    await familyOf(c, you).setTimeZone(name);
    return c.json({ ok: true });
  });

  // --- An adult's phone: what the children may open ---

  const saved = (c: Ctx, answer: number | 'gone' | 'full') => {
    if (answer === 'gone') return done(c, false);
    if (answer === 'full') throw new Refused(409, 'That’s as many as a family can have. Remove one first.', 'full');
    return c.json({ id: answer });
  };
  app.get('/api/family/rules', async (c) => c.json(await familyOf(c, await member(c)).rules()));
  app.post('/api/family/activities', async (c) => saved(c, await familyOf(c, await member(c)).saveActivity(null, activity(await body(c)))));
  app.put('/api/family/activities/:id', async (c) => saved(c, await familyOf(c, await member(c)).saveActivity(id(c), activity(await body(c)))));
  app.delete('/api/family/activities/:id', async (c) => done(c, await familyOf(c, await member(c)).removeActivity(id(c))));
  app.put('/api/family/blocks', async (c) => {
    const you = await member(c);
    return saved(c, await familyOf(c, you).saveBlock(block(await body(c)), you.id));
  });
  app.delete('/api/family/blocks/:id', async (c) => done(c, await familyOf(c, await member(c)).removeBlock(id(c))));

  // --- An adult's phone: how long they may play ---

  app.get('/api/family/limits', async (c) => c.json(await familyOf(c, await member(c)).limits()));
  /** `amounts` null takes the limit away. */
  app.put('/api/family/limits', async (c) => {
    const family = familyOf(c, await member(c));
    const input = await body(c);
    return done(c, (await family.saveLimit(limitOf(input), orNull(input.amounts, amounts))) === 'ok');
  });
  /** `nights` null takes the bedtime away. */
  app.put('/api/family/bedtimes', async (c) => {
    const family = familyOf(c, await member(c));
    const input = await body(c);
    return done(c, (await family.saveBedtime(orNull(input.personId, (id) => number(id)), orNull(input.nights, nights))) === 'ok');
  });
  app.put('/api/family/weekend', async (c) => {
    const family = familyOf(c, await member(c));
    await family.setWeekend(number((await body(c)).days, 0, 127));
    return c.json({ ok: true });
  });
  app.post('/api/family/children/:id/time', async (c) => {
    const you = await member(c);
    const given = await familyOf(c, you).giveTime(id(c), minutesGiven((await body(c)).minutes), you.id);
    return given === 'gone' ? done(c, false) : c.json(given);
  });
  app.post('/api/family/time-asks/:id', async (c) => {
    const you = await member(c);
    const answer = await familyOf(c, you).answerTimeAsk(id(c), timeAnswer(await body(c)), you.id);
    if (answer === 'gone') throw new Refused(409, 'That has been answered, or it ended.', 'gone');
    return c.json(answer);
  });

  app.post('/api/family/asks/:id', async (c) => {
    const you = await member(c);
    const answer = await familyOf(c, you).answerAsk(id(c), askAnswer(await body(c)), you.id);
    if (answer === 'gone') throw new Refused(409, 'That has been answered, or it ended.', 'gone');
    if (answer === 'crowded') throw new Refused(409, 'That activity has as many places as it can. Put this in one of its own.', 'full');
    if (answer === 'full') throw new Refused(409, 'That’s as many activities as a family can have. Remove one first.', 'full');
    return c.json({ ok: true });
  });
  app.post('/api/family/children/:id/playroom', async (c) => {
    const family = familyOf(c, await member(c));
    const answer = await family.startPlayroom(id(c), list((await body(c)).activities, MOST_ACTIVITIES, (one) => activity({ ...object(one), children: null })));
    if (answer === 'full') throw new Refused(409, 'That’s more activities than a family can have. Keep fewer.', 'full');
    return done(c, answer === 'ok');
  });

  // --- An adult's phone: a child's history ---

  const found = <T>(c: Ctx, value: T | null) => {
    if (value === null) throw new Refused(404, 'That is no longer there.');
    return c.json(value);
  };
  app.get('/api/family/children/:id/sites', async (c) => {
    const family = familyOf(c, await member(c));
    return found(c, await family.childSites(id(c), dates(c.req.query('from'), c.req.query('to'), MOST_DAYS)));
  });
  app.get('/api/family/children/:id/hours', async (c) => {
    const family = familyOf(c, await member(c));
    return found(c, await family.childHours(id(c), dates(c.req.query('from'), c.req.query('to'), MOST_DAYS_BY_HOUR)));
  });
  app.get('/api/family/children/:id/favorites', async (c) => found(c, await familyOf(c, await member(c)).childFavorites(id(c))));
  app.get('/api/family/children/:id/blocked', async (c) => {
    const family = familyOf(c, await member(c));
    const before = c.req.query('before')?.split('.').map(Number);
    return found(c, await family.childBlocked(id(c), before ? { blockedMs: moment(before[0]), deviceId: number(before[1]), blockedId: moment(before[2]) } : null));
  });
  /** `before`: the three numbers of the last answer's, with a dot between. */
  app.get('/api/family/children/:id/visits', async (c) => {
    const family = familyOf(c, await member(c));
    const [site, before] = [c.req.query('site'), c.req.query('before')?.split('.').map(Number)];
    const key = before ? visitKey({ startedMs: before[0], deviceId: before[1], visitId: before[2] }) : null;
    return found(c, await family.childVisits(id(c), site === undefined ? null : number(Number(site), 1, Number.MAX_SAFE_INTEGER), key));
  });

  app.delete('/api/family/computers/:id', async (c) => done(c, await familyOf(c, await member(c)).removeComputer(id(c))));

  app.post('/api/family/requests/:id', async (c) => {
    const you = await admin(c);
    const { yes } = await body(c);
    if (typeof yes !== 'boolean') throw bad();
    const family = familyOf(c, you);
    const answer = await family.answer(id(c), yes);
    if (answer.state === 'gone') throw new Refused(409, 'Another admin has answered that.', 'gone');
    if (answer.state === 'full') throw full();
    if (answer.state === 'invite') {
      await invite(c, you, { name: answer.name, email: answer.email, makesAdmin: false });
      await family.invited(id(c));
    }
    return c.json({ ok: true });
  });

  app.post('/api/family/invitations', async (c) => {
    const you = await admin(c);
    await invite(c, you, invitee(await body(c)));
    return c.json({ ok: true }, 201);
  });

  // --- An adult's phone: an invitation ---

  const invitation = async (db: Db, code: unknown, lock = false) => {
    const { rows } = await sql<{ id: number; family_id: number; name: string; makes_admin: boolean; by: string }>`
      SELECT i.id, i.family_id, i.name, i.makes_admin, a.name AS by FROM invitation i JOIN adult a ON a.id = i.invited_by
      WHERE i.code_hash = ${hash(bytes(code, 32))} AND i.expires_at > now() ${lock ? sql`FOR UPDATE OF i` : sql``}`.execute(db);
    return rows[0];
  };
  const inFamily = () => new Refused(409, 'You are already in a family, and can only be in one.', 'member');
  const noInvitation = () => new Refused(404, 'That invitation was used, replaced or ran out. Ask for a new one.', 'ended');

  app.post('/api/invitation', async (c) => {
    const user = await signedIn(c);
    const { code } = await body(c);
    if (await memberOf(c.var.db, user.id)) throw inFamily();
    const found = await invitation(c.var.db, code);
    if (!found) throw noInvitation();
    return c.json({ by: found.by, makesAdmin: found.makes_admin, email: user.email });
  });

  app.post('/api/invitation/accept', async (c) => {
    const user = await signedIn(c);
    const { code } = await body(c);
    const familyId = await c.var.db.transaction().execute(async (db) => {
      await lockUser(db, user.id);
      if (await memberOf(db, user.id)) throw inFamily();
      const found = await invitation(db, code, true);
      if (!found) throw noInvitation();
      if (!(await c.var.services.family(found.family_id).hasRoom())) throw full();
      await sql`INSERT INTO adult (family_id, user_id, name, is_admin) VALUES (${found.family_id}, ${user.id}, ${found.name}, ${found.makes_admin})`.execute(db);
      await sql`DELETE FROM invitation WHERE id = ${found.id}`.execute(db);
      return found.family_id;
    });
    // Should this fail, their page adds them when it next loads.
    await c.var.services.family(familyId).people(plain(await adultsOf(c.var.db, familyId)));
    return c.json({ ok: true });
  });

  // --- An adult's phone: opening their own profile ---

  const opening = async (c: Ctx, approve: boolean) => {
    const you = await member(c);
    const found = await familyOf(c, you).opening(you.id, bytes((await body(c)).code, 16), approve);
    if (!found) throw new Refused(404, 'That code ran out, or is for someone else’s profile.', 'ended');
    return c.json(found);
  };
  app.post('/api/opening', (c) => opening(c, false));
  app.post('/api/opening/approve', (c) => opening(c, true));

  return app;
}

/** The paths `familyRoutes` answers. */
export const FAMILY_PATHS = ['/api/computer/*', '/api/pairing/*', '/api/family/*', '/api/family', '/api/invitation/*', '/api/invitation', '/api/opening/*', '/api/opening'];
