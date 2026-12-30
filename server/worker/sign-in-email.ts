// The sign-in email, apart from the Worker that sends it, so its stories show
// what a parent gets. The code stays out of the subject and the preview line:
// both show on a locked phone, where a child could read them.
import type { SignInEmailInput } from '@pgstencil/auth/better-auth';
import { escapeHtml, type EmailMessage } from 'pgstencil/email';
import { emailPage, FONT } from './email-page.ts';

/** The policy's `renderEmail`. */
export function signInEmail({ email, otp, expiresInMinutes, appName, from }: SignInEmailInput): EmailMessage {
  const app = appName ?? 'Bounce House';
  const heading = 'Here’s your sign-in code';
  const how = `Enter it on the ${app} sign-in page. It works once and expires in ${expiresInMinutes} minutes.`;
  const unasked = 'Didn’t ask for a code?';
  const ignore = 'You can ignore this email. Nobody can sign in without the code, so don’t share it.';
  return {
    from,
    to: [email],
    subject: `Your ${app} sign-in code`,
    text: `Your ${app} sign-in code is:\n\n${otp}\n\n${how}\n\n${unasked} ${ignore}\n\n${app}\nhttps://bouncehou.se\n`,
    html: emailPage({
      app: escapeHtml(app),
      preview: escapeHtml(how),
      heading: escapeHtml(heading),
      how: escapeHtml(how),
      main: code(escapeHtml(otp)),
      unasked: escapeHtml(unasked),
      ignore: escapeHtml(ignore),
    }),
  };
}

/** One unbroken run of digits, spaced by styling alone, so it copies clean. */
const code = (otp: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" bgcolor="#ffbe0b" style="padding:26px 0 26px 9px;background-color:#ffbe0b;border-radius:16px;${FONT};font-size:46px;line-height:52px;mso-line-height-rule:exactly;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:9px;white-space:nowrap;color:#101f4d">${otp}</td></tr>
</table>`;
