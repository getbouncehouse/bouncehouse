// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { moreText, showCover, type Told } from '../src/coverview';
import { showWarning, warningText } from '../src/warningview';

const name = '<b>Chess</b><img src=x>';
const none = { ask: async () => {}, start: async () => {}, leave: async () => {} };

it('shows what was typed as text, never as markup', async () => {
  const root = document.createElement('main');
  showCover(root, { ...none, read: async () => ({ what: { kind: 'activity', name }, more: null, asked: { isAllowed: false, message: name, saidBy: name }, elsewhere: true }) });
  await vi.waitFor(() => expect(root.querySelector('.bubble')!.textContent).toBe(name));
  expect(root.querySelector('h1')!.textContent).toContain(name);
  showWarning(root.appendChild(document.createElement('div')), `?${new URLSearchParams({ kind: 'activity', name, minutes: '5' })}`);
  expect(root.querySelector('b, img')).toBeNull();
});

it('keeps saying that the child asked until what the app tells changes', async () => {
  const root = document.createElement('main');
  let told: Told | null = { what: { kind: 'day' }, more: null, asked: null, elsewhere: false };
  const refresh = showCover(root, { ...none, read: async () => told });
  const ask = root.querySelector<HTMLButtonElement>('.ask')!;
  await vi.waitFor(() => expect(ask.textContent).toBe('Ask for more time'));
  ask.click();
  await vi.waitFor(() => expect(ask.hidden).toBe(true));
  await refresh();
  expect(ask.hidden).toBe(true);
  told = { ...told, asked: { isAllowed: false, message: null, saidBy: null } };
  await refresh();
  expect([ask.hidden, ask.textContent, root.querySelector('.state')!.textContent]).toEqual([false, 'Ask again', 'A grown-up said no']);
});

it('says when there is more by the family’s clock', () => {
  const at = (iso: string, days: number, isMidnight = false) => ({ atMs: Date.parse(iso), zone: 'Asia/Tokyo', days, isMidnight });
  const day = { kind: 'day' } as const;
  // A space before AM may be a narrow one.
  const text = (told: Parameters<typeof moreText>[0]) => moreText(told, 'en-US').replace(/\s/g, ' ');
  expect(text({ what: day, more: at('2027-01-05T00:00:00+09:00', 1, true) })).toBe('There’s more tomorrow.');
  expect(text({ what: { kind: 'bedtime' }, more: at('2027-01-05T07:30:00+09:00', 0) })).toBe('You can play again at 7:30 AM.');
  expect(text({ what: day, more: at('2027-01-09T07:00:00+09:00', 5) })).toBe('There’s more on Saturday at 7:00 AM.');
  expect(text({ what: day, more: null })).toBe('');
  expect(warningText('?kind=activity&name=Chess&minutes=1')).toBe('1 minute of Chess left');
});
