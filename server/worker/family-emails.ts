// The emails about a family. A name in one was typed by somebody, maybe a
// child, so it is escaped, and kept out of the subject line.
import { escapeHtml, type EmailMessage } from 'pgstencil/email';
import { emailPage, FONT } from './email-page.ts';

const APP = 'Bounce House';

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#1b52e0" style="background-color:#1b52e0;border-radius:12px"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 28px;${FONT};font-size:17px;line-height:24px;font-weight:700;color:#ffffff;text-decoration:none">${escapeHtml(label)}</a></td></tr></table>`;

function message(t: { from: string; to: string[]; subject: string; heading: string; how: string; link: string; label: string; unasked: string; ignore: string }): EmailMessage {
  return {
    from: t.from,
    to: t.to,
    subject: t.subject,
    text: `${t.heading}\n\n${t.how}\n\n${t.label}: ${t.link}\n\n${t.unasked} ${t.ignore}\n\n${APP}\nhttps://bouncehou.se\n`,
    html: emailPage({
      app: APP,
      preview: escapeHtml(t.how),
      heading: escapeHtml(t.heading),
      how: escapeHtml(t.how),
      main: button(t.link, t.label),
      unasked: escapeHtml(t.unasked),
      ignore: escapeHtml(t.ignore),
    }),
  };
}

/** To an adult an admin invited. The link's code follows `#`, which a browser never sends. */
export const invitationEmail = (t: { from: string; origin: string; to: string; by: string; code: string }) =>
  message({
    from: t.from,
    to: [t.to],
    subject: `You’re invited to a family on ${APP}`,
    heading: `Join ${t.by}’s family`,
    how: 'You’ll see the family’s children and computers, and help look after them. The link works once, for 7 days.',
    link: `${t.origin}/invitation#${t.code}`,
    label: 'See the invitation',
    unasked: 'Don’t know who this is?',
    ignore: 'You can ignore this email. Nothing happens unless you accept.',
  });

/**
 * To every adult, when a child asks for a page. It names the site, and not in
 * what a locked phone shows. The page's whole address, which can say much more,
 * is only on the phone's page, as an email outlives the ask.
 */
export const askEmail = (t: { from: string; origin: string; to: string; child: string; site: string; computer: string }) =>
  message({
    from: t.from,
    to: [t.to],
    subject: `A child asked to open something on ${APP}`,
    heading: `${t.child} asked to open ${t.site}`,
    how: `They asked on ${t.computer}. See which page, and allow it or keep it blocked.`,
    link: `${t.origin}/`,
    label: 'Answer',
    unasked: 'Not now?',
    ignore: 'It stays blocked until an adult says yes, and the ask ends by itself after 7 days.',
  });

/** To every adult, when a child asks for more time. What ran out is on the computer alone. */
export const timeAskEmail = (t: { from: string; origin: string; to: string; child: string; computer: string }) =>
  message({
    from: t.from,
    to: [t.to],
    subject: `A child asked for more time on ${APP}`,
    heading: `${t.child} asked for more time`,
    how: `They asked on ${t.computer}. Give them 15, 30 or 60 minutes, or say no.`,
    link: `${t.origin}/`,
    label: 'Answer',
    unasked: 'Not now?',
    ignore: 'Nothing changes until an adult says yes, and the ask ends by itself at midnight.',
  });

/** To the family's admins, when someone at one of its computers asks for a profile. */
export const requestEmail = (t: { from: string; origin: string; to: string; name: string; email: string | null; computer: string }) =>
  message({
    from: t.from,
    to: [t.to],
    subject: `Someone asked for a new profile on ${APP}`,
    heading: `A profile for ${t.name}?`,
    how: `${t.email === null ? 'It’s for a child' : `It’s for an adult, ${t.email}`}. Someone asked on ${t.computer}.`,
    link: `${t.origin}/`,
    label: 'Answer',
    unasked: 'Not sure?',
    ignore: 'Nothing is added unless you or another admin says yes. The request ends by itself after 7 days.',
  });
