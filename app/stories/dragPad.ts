import type { userEvent } from 'storybook/test';

export async function dragPad(user: ReturnType<typeof userEvent.setup>, source: HTMLElement, findTarget: () => HTMLElement) {
  await user.pointer([
    { keys: '[MouseLeft>]', target: source, coords: { clientX: 1, clientY: 1 } },
    { target: source, coords: { clientX: 40, clientY: 40 } },
  ]);
  const target = findTarget();
  const rect = target.getBoundingClientRect();
  const coords = { clientX: rect.left + 16, clientY: rect.top + 10 };
  await user.pointer([{ target, coords }, { keys: '[/MouseLeft]', target, coords }]);
}
