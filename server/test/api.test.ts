import { afterEach, expect, test, vi } from 'vitest';
import { getPairing, getSession, invite, ShownError } from '../src/api.ts';

afterEach(() => vi.unstubAllGlobals());

/** What the phone shows when the server answers `status` with `body`. */
async function shown(status: number, body: string, call: () => Promise<unknown>) {
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
  const error = await call().then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(ShownError);
  return (error as ShownError).message;
}
async function isAnswer(status: number, body: string) {
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
  return ((await getPairing('code').catch((e: unknown) => e)) as ShownError).isAnswer;
}

const invitation = () => invite('Sam', 'sam@example.test', false);

test("a family route's own failure is shown as it says", async () => {
  expect(await shown(502, JSON.stringify({ message: 'The email could not be sent. Try again.' }), invitation)).toBe('The email could not be sent. Try again.');
  expect(await shown(403, JSON.stringify({ message: 'Only an admin can do that.' }), invitation)).toBe('Only an admin can do that.');
});

test('a failure that says nothing is shown as trouble', async () => {
  expect(await shown(502, '<html>Bad gateway</html>', invitation)).toBe('Sign-in is having trouble. Try again in a few minutes.');
  expect(await shown(400, '', invitation)).toBe('That did not work. Try again.');
  expect(await shown(500, JSON.stringify({ message: 'internal detail' }), getSession)).toBe('Sign-in is having trouble. Try again in a few minutes.');
});

test('only the server’s own no ends a phone’s watch on a pairing', async () => {
  const said = JSON.stringify({ message: 'That code ran out.' });
  expect(await isAnswer(404, said)).toBe(true);
  expect(await isAnswer(503, said)).toBe(false);
  expect(await isAnswer(404, '<html>Sign in to the hotel</html>')).toBe(false);
  vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
  expect(await getPairing('code').catch((e: ShownError) => e.isAnswer)).toBe(false);
});
