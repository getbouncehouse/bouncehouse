// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { showBlocked } from '../src/blockedview';

it('shows an adult’s message as they typed it, never as markup', async () => {
  const root = document.createElement('main');
  const message = 'Not today. <b>Ask me</b> <img src=x>';
  showBlocked(root, '?why=block&to=https://a.example/', { read: async () => ({ message, saidBy: message, asked: { isAllowed: false, message, saidBy: message } }), ask: async () => {} });
  const quote = root.querySelector('.answer .bubble')!;
  await vi.waitFor(() => expect(quote.textContent).toBe(message));
  expect(quote.childElementCount).toBe(0);
  expect(root.querySelector('.block')!.textContent).toContain(message);
  expect(root.querySelector('b, img')).toBeNull();
});
