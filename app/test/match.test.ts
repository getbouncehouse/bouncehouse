// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { fireEvent, within } from 'storybook/test';
import { expect, it, vi } from 'vitest';
import type { Chosen } from '../src/api';
import { MatchProfiles } from '../src/family/MatchProfiles';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('a profile is given by dragging it anywhere on a person, and people already in the family can be changed', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const finished = vi.fn<(chosen: Chosen) => void>();
  const here = (id: number, nickname: string) => ({ id, nickname, avatar: '🐸', color: '#2c9a4b', playedMs: null, saves: 0, sites: [] });
  const people = [{ id: 7, name: 'Dana', avatar: '🦊', color: '#e2552d', isChild: false }, { id: 8, name: 'Mia', avatar: '🦄', color: '#9b51e0', isChild: true }];
  await act(async () => createRoot(host).render(createElement(MatchProfiles, { you: 7, name: 'Dana', isAdmin: true, people, profiles: [here(1, 'Player 1'), here(2, 'Player 2')], onFinish: finished })));
  const screen = within(host);
  const face = (name: string) => screen.getByRole('button', { name: `Change how ${name} looks` });
  const drag = async (profile: string, to: Element | null, end: 'pointerUp' | 'pointerCancel' = 'pointerUp') => {
    document.elementFromPoint = () => to;
    const card = screen.getByRole('button', { name: new RegExp(profile) });
    await act(async () => void fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10 }));
    await act(async () => void fireEvent.pointerMove(window, { clientX: 60, clientY: 60 }));
    await act(async () => {
      fireEvent[end](window, { clientX: 60, clientY: 60 });
      // The browser's own click, right after a release over the same card.
      if (to === card) fireEvent.click(card);
    });
  };
  await drag('Player 1', face('Mia'));
  // Onto someone who has one: the two trade places.
  await drag('Player 2', face('Mia'));
  await drag('Player 1', face('Dana'));
  await drag('Player 1', face('Mia'), 'pointerCancel');
  await drag('Player 1', null);
  await drag('Player 1', screen.getByRole('button', { name: /Player 1/ }));
  expect(screen.queryByRole('button', { name: /^Put/ })).toBeNull();
  await act(async () => void fireEvent.change(screen.getByRole('textbox', { name: 'Child’s name' }), { target: { value: 'Mimi' } }));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Finish' })));
  expect(finished.mock.calls[0]![0]).toEqual({
    you: null, children: [], invitations: [],
    // Someone in the family keeps their look whatever profile they are given.
    changed: [{ id: 8, name: 'Mimi', avatar: '🦄', color: '#9b51e0' }],
    keep: expect.arrayContaining([[1, 'you'], [2, { known: 8 }]]),
  });
});
