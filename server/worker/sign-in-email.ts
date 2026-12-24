// The sign-in email, apart from the Worker that sends it, so its stories show
// what a parent gets. The code stays out of the subject and the preview line:
// both show on a locked phone, where a child could read them.
import type { SignInEmailInput } from '@pgstencil/auth/better-auth';
import { escapeHtml, type EmailMessage } from 'pgstencil/email';

const FONT = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
/** Served by this Worker, from `server/public/email/`. */
const CASTLE = 'https://bouncehou.se/email/castle.png';
/** Blank characters after the preview line, so a mail list shows nothing past it. */
const PREVIEW_END = '&#847;&zwnj;&nbsp;'.repeat(80);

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
    html: page({
      app: escapeHtml(app),
      preview: escapeHtml(how),
      heading: escapeHtml(heading),
      how: escapeHtml(how),
      otp: escapeHtml(otp),
      unasked: escapeHtml(unasked),
      ignore: escapeHtml(ignore),
    }),
  };
}

/**
 * Tables and inline styles, for clients that drop `<style>`; its rules add dark
 * colors and Outlook's font. The castle is a background, so a client that blocks
 * pictures leaves space, not a broken picture; the name under it is text. The
 * code is one unbroken run of digits, spaced by styling alone, so it copies clean.
 */
const page = (t: Record<'app' | 'preview' | 'heading' | 'how' | 'otp' | 'unasked' | 'ignore', string>) => `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no">
<title>${t.heading}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .ground { background-color: #0a1433 !important; }
  .card { background-color: #101f4d !important; border-color: #2b3d7a !important; }
  .ink { color: #ffffff !important; }
  .quiet { color: #bac4e6 !important; }
  .rule { border-color: #2b3d7a !important; }
}
</style>
<!--[if mso]><style>* { font-family: 'Segoe UI', Arial, sans-serif !important; }</style><![endif]-->
</head>
<body class="ground" style="margin:0;padding:0;background-color:#eef2fc;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;mso-hide:all">${t.preview}${PREVIEW_END}</div>
<table role="presentation" class="ground" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef2fc" style="background-color:#eef2fc">
<tr><td align="center" style="padding:32px 12px 40px">
<!--[if mso]><table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px">
<tr><td align="center" style="padding:0 0 20px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
<tr><td width="64" height="58" style="width:64px;height:58px;font-size:0;line-height:0;background:url(${CASTLE}) center/64px 58px no-repeat"><!--[if mso]><img src="${CASTLE}" width="64" height="58" alt=""><![endif]--></td></tr>
</table>
<p class="ink" style="margin:10px 0 0;${FONT};font-size:20px;line-height:26px;font-weight:800;letter-spacing:-0.01em;color:#101f4d">${t.app}</p>
</td></tr>
<tr><td class="card" align="center" bgcolor="#ffffff" style="padding:32px 24px 26px;background-color:#ffffff;border:1px solid #d7dff5;border-radius:20px">
<h1 class="ink" style="margin:0 0 8px;${FONT};font-size:26px;line-height:32px;font-weight:700;letter-spacing:-0.01em;color:#101f4d">${t.heading}</h1>
<p class="quiet" style="margin:0 0 24px;${FONT};font-size:17px;line-height:26px;color:#5a6384">${t.how}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" bgcolor="#ffbe0b" style="padding:26px 0 26px 9px;background-color:#ffbe0b;border-radius:16px;${FONT};font-size:46px;line-height:52px;mso-line-height-rule:exactly;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:9px;white-space:nowrap;color:#101f4d">${t.otp}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px">
<tr><td class="rule" align="center" style="padding:20px 0 0;border-top:1px solid #d7dff5">
<p class="quiet" style="margin:0;${FONT};font-size:15px;line-height:23px;color:#5a6384"><strong class="ink" style="color:#101f4d">${t.unasked}</strong> ${t.ignore}</p>
</td></tr>
</table>
</td></tr>
<tr><td class="quiet" align="center" style="padding:20px 4px 0;${FONT};font-size:14px;line-height:21px;color:#5a6384">Accounts are for parents. Kids don’t need one.<br><a class="quiet" href="https://bouncehou.se" style="color:#5a6384;text-decoration:underline">bouncehou.se</a></td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
