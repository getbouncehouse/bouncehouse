import type { Dates } from '../worker/family.ts';
import type { Zone } from '../worker/family-time.ts';
import type { Answer, WaitingAsk } from '../worker/asks.ts';
import type { BlockedKey, BlockedPages, Counted, DayHours, Favorite, ReadBlocked, ReadVisit, Sites, VisitKey, VisitsPage } from '../worker/history.ts';
import type { Amounts, LimitKind, LimitOf, Limits as KeptLimits, Nights } from '../worker/limits.ts';
import type { Activity, Mode, NewActivity, NewBlock, Rules } from '../worker/rules.ts';
import type { TimeAnswer, WaitingTimeAsk } from '../worker/time-asks.ts';

export type { Activity, BlockedKey, DayHours, Mode, NewActivity, Rules, Sites, VisitKey };
export type { Amounts, Counted, LimitKind, LimitOf, Nights };
export type Ask = WaitingAsk;
export type TimeAsk = WaitingTimeAsk;
export type Limits = KeptLimits & { used: Counted[] };
export type Blocked = ReadBlocked;
// The server's numbers for them. Its modules also hold what only it may run.
export const MODE = { playroom: 1, adventure: 2 } as const;
export const REASON = { unnamed: 1, block: 2, kidSafe: 3 } as const;
export const LIMIT = { day: 1, candy: 2, activity: 3 } as const;
/** Minutes an adult may give. */
export const GIVEN = [15, 30, 60] as const;
export type Visit = ReadVisit;

export const providerNames = {
  google: 'Google',
  apple: 'Apple',
  microsoft: 'Microsoft',
  facebook: 'Facebook',
} as const;
export type Provider = keyof typeof providerNames;
export const isProvider = (id: unknown): id is Provider =>
  typeof id === 'string' && Object.hasOwn(providerNames, id);

export interface Session {
  user: { id: string; email: string };
}

/** A failure whose message can be shown as it is. */
export class ShownError extends Error {
  /** `isAnswer`: the server said no, so asking again gets the same. */
  constructor(message: string, readonly isAnswer = false) {
    super(message);
  }
}

export const messageOf = (error: unknown) => (error instanceof ShownError ? error.message : 'That did not work. Try again.');

async function json<T>(path: string, init?: RequestInit, refused?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, cache: 'no-store' });
  } catch {
    throw new ShownError('Could not connect. Check your internet and try again.');
  }
  if (response.status === 429 && path.startsWith('/api/auth/'))
    throw new ShownError('Too many tries. Wait a minute, then try again. If it keeps happening, come back later.');
  if (!response.ok) {
    // A family's routes say themselves what went wrong, their own failures included.
    const said = path.startsWith('/api/auth/') ? null : ((await response.json().catch(() => null)) as { message?: string } | null);
    if (said?.message) throw new ShownError(said.message, response.status < 500);
    if (response.status >= 500) throw new ShownError('Sign-in is having trouble. Try again in a few minutes.');
    throw new ShownError(refused ?? 'That did not work. Try again.');
  }
  return response.json() as Promise<T>;
}

async function post<T>(path: string, body: unknown, refused?: string) {
  const { csrf } = await json<{ csrf: string }>('/api/auth/csrf');
  return json<T>(
    `/api/auth/${path}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify(body),
    },
    refused,
  );
}

export const getSession = () => json<Session | null>('/api/auth/get-session');
/** The providers this deployment has credentials for, in the order shown. */
export async function getProviders() {
  const enabled = await json<string[]>('/api/providers');
  return (Object.keys(providerNames) as Provider[]).filter((id) => enabled.includes(id));
}
export const sendCode = (email: string) =>
  post(
    'email-otp/send-verification-otp',
    { email, type: 'sign-in' },
    'We could not send a code there. Check the email address.',
  );
export const verifyCode = (email: string, otp: string) =>
  post(
    'sign-in/email-otp',
    { email, otp },
    'That code did not work. Check it, or send a new one.',
  );
export const signOut = () => post('sign-out', {});
/** Leaves for the provider's own sign-in page. */
export async function continueWith(provider: Provider) {
  const { url } = await post<{ url: string }>('sign-in/social', { provider });
  if (!url.startsWith('https://')) throw new ShownError('That did not work. Try again.');
  location.assign(url);
}

// --- The family ---

interface Person {
  id: number;
  name: string;
  avatar: string;
  color: number;
}
export interface Family {
  isAdmin: boolean;
  adults: (Person & { you: boolean; isAdmin: boolean; kidSafe: boolean })[];
  children: (Person & { cardCode: string | null; mode: Mode; extraUntilMs: number | null })[];
  computers: { id: number; name: string; seenMs: number }[];
  timeZones: Zone[];
  /** Pages the children wait to hear about. */
  asks: Ask[];
  /** Children who wait for more time. */
  timeAsks: TimeAsk[];
  requests: { id: number; name: string; email: string | null; computer: string }[];
  invitations: { name: string; email: string }[];
}
export interface Pairing {
  computer: string;
  state: 'waiting' | 'claimed' | 'verified' | 'joined';
  digits: string | null;
}

const send = <T = unknown>(method: string, path: string, body: unknown = {}) =>
  json<T>(`/api/${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const getFamily = () => json<Family | null>('/api/family');
export const getPairing = (code: string) => json<Pairing>(`/api/pairing/${code}`);
export const claimPairing = (code: string) => send<Pairing>('POST', `pairing/${code}/claim`);
export const getInvitation = (code: string) => send<{ by: string; makesAdmin: boolean; email: string }>('POST', 'invitation', { code });
export const acceptInvitation = (code: string) => send('POST', 'invitation/accept', { code });
export const getOpening = (code: string) => send<{ computer: string }>('POST', 'opening', { code });
export const approveOpening = (code: string) => send('POST', 'opening/approve', { code });
export const addChild = (name: string) => send('POST', 'family/children', { name });
export const rename = (id: number, name: string) => send('PATCH', `family/people/${id}`, { name });
export const setKidSafe = (id: number, kidSafe: boolean) => send('PATCH', `family/people/${id}`, { kidSafe });
export const setCard = (id: number, wanted: boolean) => send(wanted ? 'PUT' : 'DELETE', `family/children/${id}/card`);
export const removeChild = (id: number) => send('DELETE', `family/children/${id}`);
export const removeAdult = (id: number) => send('DELETE', `family/adults/${id}`);
export const removeComputer = (id: number) => send('DELETE', `family/computers/${id}`);
export const answerRequest = (id: number, yes: boolean) => send('POST', `family/requests/${id}`, { yes });
export const invite = (name: string, email: string, makesAdmin: boolean) => send('POST', 'family/invitations', { name, email, makesAdmin });
export const setTimeZone = (name: string) => send('PUT', 'family/time-zone', { name });
export const setMode = (id: number, mode: Mode) => send('PATCH', `family/people/${id}`, { mode });
export const startPlayroom = (child: number, activities: NewActivity[]) => send('POST', `family/children/${child}/playroom`, { activities });
export const getRules = () => json<Rules>('/api/family/rules');
export const saveActivity = (id: number | null, activity: NewActivity) => send(id === null ? 'POST' : 'PUT', `family/activities${id === null ? '' : `/${id}`}`, activity);
export const removeActivity = (id: number) => send('DELETE', `family/activities/${id}`);
export const saveBlock = (block: NewBlock) => send('PUT', 'family/blocks', block);
export const removeBlock = (id: number) => send('DELETE', `family/blocks/${id}`);
export const answerAsk = (id: number, answer: Answer) => send('POST', `family/asks/${id}`, answer);
export const getLimits = () => json<Limits>('/api/family/limits');
export const saveLimit = (limit: LimitOf, amounts: Amounts | null) => send('PUT', 'family/limits', { ...limit, amounts });
export const saveBedtime = (personId: number | null, nights: Nights | null) => send('PUT', 'family/bedtimes', { personId, nights });
export const setWeekend = (days: number) => send('PUT', 'family/weekend', { days });
export const giveTime = (child: number, minutes: number) => send('POST', `family/children/${child}/time`, { minutes });
export const answerTimeAsk = (id: number, answer: TimeAnswer) => send('POST', `family/time-asks/${id}`, answer);
export const getFavorites = (child: number) => json<Favorite[]>(`/api/family/children/${child}/favorites`);
export const getBlocked = (child: number, before: BlockedKey | null) =>
  json<BlockedPages>(`/api/family/children/${child}/blocked${before ? `?before=${before.blockedMs}.${before.deviceId}.${before.blockedId}` : ''}`);
export const getSites = (child: number, { from, to }: Dates) => json<Sites>(`/api/family/children/${child}/sites?from=${from}&to=${to}`);
export const getHours = (child: number, { from, to }: Dates) => json<DayHours[]>(`/api/family/children/${child}/hours?from=${from}&to=${to}`);
export function getVisits(child: number, site: number | null, before: VisitKey | null) {
  const query = new URLSearchParams({
    ...(site === null ? {} : { site: String(site) }),
    ...(before ? { before: `${before.startedMs}.${before.deviceId}.${before.visitId}` } : {}),
  });
  return json<VisitsPage>(`/api/family/children/${child}/visits?${query}`);
}
