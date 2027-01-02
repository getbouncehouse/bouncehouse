// Every email the sign-in server sends, each from the function its sender
// calls; a new email gets a story here.
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect } from 'storybook/test';
import { askEmail, invitationEmail, requestEmail, timeAskEmail } from '../../server/worker/family-emails';
import { authPolicy } from '../../server/worker/policy';

interface EmailProps {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  /** Which part the reader's mail program shows. */
  part: 'html' | 'text';
  appearance: 'light' | 'dark';
  /** The reader's column, in pixels. */
  width: number;
  /** Whether the mail program loads pictures before it is asked to. */
  pictures: 'loaded' | 'blocked';
}

/** The email as that mail program draws it: its pictures come from this Storybook, not the live site. */
function drawn({ html, appearance, pictures }: EmailProps) {
  const themed = html.replaceAll('(prefers-color-scheme: dark)', appearance === 'dark' ? 'all' : 'not all');
  return pictures === 'loaded'
    ? themed.replaceAll('https://bouncehou.se/email/', '/email/')
    : themed.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="img-src 'none'">`);
}

/** One email in a mail program: who it is from, its subject, and one of its parts. */
function EmailClient(props: EmailProps) {
  const { from, to, subject, text, part, appearance, width } = props;
  const [height, setHeight] = useState(0);
  const [ink, quiet, ground, line] =
    appearance === 'dark' ? ['#f2f2f2', '#a6a6a6', '#1b1b1b', '#3a3a3a'] : ['#1b1b1b', '#666666', '#ffffff', '#dddddd'];
  return (
    <div style={{ minHeight: '100vh', background: ground, color: ink, font: '14px/1.5 system-ui, sans-serif' }}>
      <div style={{ maxWidth: width, margin: '0 auto' }}>
        <header style={{ padding: '16px', borderBottom: `1px solid ${line}`, overflowWrap: 'anywhere' }}>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{subject}</div>
          <div style={{ color: quiet }}>{from}</div>
          <div style={{ color: quiet }}>to {to.join(', ')}</div>
        </header>
        {part === 'html' ? (
          <iframe
            title={subject}
            sandbox="allow-same-origin"
            srcDoc={drawn(props)}
            style={{ display: 'block', width: '100%', height, border: 0, colorScheme: appearance }}
            onLoad={(event) => setHeight(event.currentTarget.contentDocument!.documentElement.scrollHeight)}
          />
        ) : (
          <pre style={{ margin: 0, padding: 16, font: '14px/1.5 ui-monospace, Consolas, monospace', whiteSpace: 'pre-wrap' }}>
            {text}
          </pre>
        )}
      </div>
    </div>
  );
}

const meta = {
  title: 'Emails',
  component: EmailClient,
  args: {
    ...authPolicy.renderEmail({
      email: 'parent@example.com',
      otp: '482915',
      expiresInMinutes: 10,
      appName: authPolicy.appName,
      from: 'Bounce House <signin@bouncehou.se>',
    }),
    part: 'html',
    appearance: 'light',
    width: 720,
    pictures: 'loaded',
  },
  argTypes: {
    part: { control: 'inline-radio', options: ['html', 'text'] },
    appearance: { control: 'inline-radio', options: ['light', 'dark'] },
    pictures: { control: 'inline-radio', options: ['loaded', 'blocked'] },
    width: { control: { type: 'range', min: 320, max: 900, step: 10 } },
  },
  // Checks the source: jsdom, where these also run, never loads a `srcdoc`.
  play: async ({ canvas, args }) => {
    // The one thing each is for: the code, or the link.
    const [main] = args.text.match(/^\d{6}$|https:\S+(?=\n\n)/m)!;
    if (args.part === 'text') return void (await expect(canvas.getByText((_, element) => element?.tagName === 'PRE' && element.textContent!.includes(main))).toBeVisible());
    await expect(canvas.getByTitle<HTMLIFrameElement>(args.subject).srcdoc).toContain(main);
  },
} satisfies Meta<typeof EmailClient>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Desktop: Story = {};
export const DesktopDark: Story = { args: { appearance: 'dark' } };
export const Phone: Story = { args: { width: 375 } };
export const PhoneDark: Story = { args: { width: 375, appearance: 'dark' } };
/** As many programs first show an email from a new sender. */
export const PicturesBlocked: Story = { args: { pictures: 'blocked' } };
export const PlainText: Story = { args: { part: 'text' } };

const ours = { from: 'Bounce House <signin@bouncehou.se>', origin: 'https://bouncehou.se' };
const invitation = invitationEmail({ ...ours, to: 'alex@example.com', by: 'Dana', code: 'NM-PqMoUsaJewtk7dr-erEt_z9S20kVtAcje3qHWRZk' });
export const Invitation: Story = { args: invitation };
export const InvitationPhoneDark: Story = { args: { ...invitation, width: 375, appearance: 'dark' } };
export const InvitationPlainText: Story = { args: { ...invitation, part: 'text' } };
/** To an admin. The names are what someone at the computer typed. */
const asked = { ...ours, to: 'dana@example.com', computer: 'Living room PC' };
export const ChildAskedFor: Story = { args: requestEmail({ ...asked, name: 'Leo', email: null }) };
export const AdultAskedFor: Story = { args: { ...requestEmail({ ...asked, name: 'Alex', email: 'alex@example.com' }), width: 375 } };
/** To every adult. It names the site, and never the page. */
const askedToOpen = askEmail({ ...ours, to: 'dana@example.com', child: 'Mia', site: 'roblox.com', computer: 'Living room PC' });
export const MoreTimeAskedFor: Story = { args: timeAskEmail({ ...ours, to: 'dana@example.com', child: 'Mia', computer: 'Living room PC' }) };
export const PageAskedFor: Story = { args: askedToOpen };
export const PageAskedForPhoneDark: Story = { args: { ...askedToOpen, width: 375, appearance: 'dark' } };
