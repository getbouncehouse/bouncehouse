import { describe, expect, it } from 'vitest';
import { padHtml } from '../src/padview';

describe('the controller check', () => {
  it('points at the pane’s bar without saying which side it is on, since a pane away from the top has it along its bottom', () => {
    const html = padHtml([], []);
    expect(html).toContain('this pane’s bar');
    expect(html).not.toMatch(/\b(above|below)\b/);
  });
});
