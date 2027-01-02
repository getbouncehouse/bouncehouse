// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { showStart } from '../src/startview';

it('shows what people typed and pages are called as text, never as markup', async () => {
  const root = document.createElement('nav');
  const typed = '<b>Promise!</b> <img src=x>';
  const start = {
    isPlayroom: false,
    activities: [{ id: 1, name: typed }],
    favorites: [{ url: 'https://a.example/', name: typed, site: 'a.example' }],
    answers: [{ url: 'https://b.example/', site: 'b.example', isAllowed: false, message: typed, saidBy: typed }],
  };
  showStart(root, { read: async () => start, open: async () => {} });
  await vi.waitFor(() => expect(root.textContent!.split(typed)).toHaveLength(5));
  expect(root.querySelector('b, img')).toBeNull();
});
