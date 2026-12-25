import type { AuthAppOptions } from '@pgstencil/auth';
import { signInEmail } from './sign-in-email.ts';

/** Sign-in rules shared by the deployed Worker and the local server. */
export const authPolicy = {
  appName: 'Bounce House',
  sessionPolicy: 'multiple',
  // One parent, one account, whichever button they press. pgstencil asks for an
  // email code before it joins a provider whose word on the address is not enough.
  accountLinking: 'same-email',
  // Its email counts only when Microsoft marks it verified (`xms_edov`).
  trustedEmailProviders: ['microsoft'],
  renderEmail: signInEmail,
  otpLength: 6,
  successPath: '/',
  errorPath: '/',
} satisfies Partial<AuthAppOptions>;
