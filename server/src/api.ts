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

/** A refusal whose message can be shown as it is. */
export class ShownError extends Error {}

async function json<T>(path: string, init?: RequestInit, refused?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, cache: 'no-store' });
  } catch {
    throw new ShownError('Could not connect. Check your internet and try again.');
  }
  if (response.status === 429)
    throw new ShownError('Too many tries. Wait a minute, then try again. If it keeps happening, come back later.');
  if (response.status >= 500)
    throw new ShownError('Sign-in is having trouble. Try again in a few minutes.');
  if (!response.ok) throw new ShownError(refused ?? 'That did not work. Try again.');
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
