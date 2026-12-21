// The storage check: exercises every member of `window.bounce` in this pane,
// so the API can be seen working without an app. It asks to be an app, as a
// page with the fallback script does; until someone agrees in the toolbar it
// shows that `bounce` is absent.
import type { Bounce, BounceArea, BounceValue } from '../../sdk/bounce';
import './storagetest.css';

const root = document.getElementById('storagetest')!;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const show = (value: unknown) => (value instanceof Uint8Array ? `Uint8Array [${Array.from(value).join(', ')}]` : (JSON.stringify(value) ?? 'undefined'));

function expect(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}
function same(actual: unknown, expected: unknown, what: string) {
  expect(show(actual) === show(expected), `${what}: got ${show(actual)}, wanted ${show(expected)}`);
}
async function rejects(promise: Promise<unknown>, name: string, what: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(error && error.name === name, `${what}: ${error ? `rejected with ${error.name}` : 'resolved'}, wanted ${name}`);
}

type Check = [name: string, run: () => Promise<void> | void];

function checks(bounce: Bounce): Check[] {
  const run = Math.random().toString(36).slice(2, 8);
  const list: Check[] = [
    ['bounce.version is 1', () => same(bounce.version, 1, 'version')],
    [
      'bounce.player has an id, a hex color and a one-character avatar',
      () => {
        const { id, color, avatar } = bounce.player;
        expect(typeof id === 'string' && id.length > 0, 'id is a string');
        expect(/^#[0-9a-f]{6}$/.test(color), `color is #rrggbb, got ${color}`);
        const graphemes = Array.from(new Intl.Segmenter().segment(avatar)).length;
        same(graphemes, 1, 'grapheme clusters in the avatar');
        same(Object.keys(bounce.player).sort(), ['avatar', 'color', 'id'], 'what a player has');
      },
    ],
    [
      'a page cannot replace bounce',
      () => {
        const before = window.bounce;
        try {
          (window as { bounce?: unknown }).bounce = {};
        } catch {}
        try {
          Object.defineProperty(window, 'bounce', { value: {} });
        } catch {}
        try {
          (bounce as { version: number }).version = 2;
        } catch {}
        expect(window.bounce === before && bounce.version === 1, 'bounce was replaced');
      },
    ],
  ];
  for (const name of ['storage', 'shared'] as const) {
    const area: BounceArea = bounce[name];
    const at = (key: string) => `storagetest/${run}/${key}`;
    list.push(
      [
        `${name}: a missing key reads as undefined`,
        async () => same(await area.get(at('missing')), undefined, 'get'),
      ],
      [
        `${name}: JSON values come back equal`,
        async () => {
          for (const value of [{ level: 4, items: ['key', null, true, 1.5], nested: { name: 'é🦊' } }, 'text', 0, false, null, []]) {
            same(await area.set(at('json'), value), undefined, 'what set resolves to');
            same(await area.get(at('json')), value, 'get');
          }
        },
      ],
      [
        `${name}: a Uint8Array comes back as a Uint8Array`,
        async () => {
          const bytes = Uint8Array.from({ length: 70000 }, (_, i) => (i * 7) % 256);
          await area.set(at('bytes'), bytes);
          const back = await area.get(at('bytes'));
          expect(back instanceof Uint8Array, 'not a Uint8Array');
          expect(back.length === bytes.length && back.every((b, i) => b === bytes[i]), 'bytes differ');
          await area.set(at('bytes'), new Uint8Array(0));
          same(await area.get(at('bytes')), new Uint8Array(0), 'empty bytes');
        },
      ],
      [
        `${name}: delete resolves whether or not the key existed`,
        async () => {
          await area.set(at('gone'), 1);
          same(await area.delete(at('gone')), undefined, 'first delete');
          same(await area.delete(at('gone')), undefined, 'second delete');
          same(await area.get(at('gone')), undefined, 'get after delete');
        },
      ],
      [
        `${name}: keys are sorted, and filtered by prefix`,
        async () => {
          // U+FF5E sorts before an emoji by code point, after it by UTF-16 unit.
          for (const key of ['keys/b', 'keys/a', 'keys/10', 'keys/\u{1F600}', 'keys/\uFF5E', 'other']) await area.set(at(key), 0);
          await area.delete(at('keys/b'));
          same(await area.keys(at('keys/')), ['keys/10', 'keys/a', 'keys/\uFF5E', 'keys/\u{1F600}'].map(at), 'keys with a prefix');
          const all = await area.keys();
          expect(all.includes(at('other')) && all.includes(at('keys/a')) && !all.includes(at('keys/b')), 'keys without a prefix');
        },
      ],
      [
        `${name}: a bad key or value rejects with TypeError`,
        async () => {
          await rejects(area.set('', 1), 'TypeError', 'empty key');
          await rejects(area.set('k'.repeat(257), 1), 'TypeError', '257-byte key');
          await rejects(area.get(7 as unknown as string), 'TypeError', 'number as key');
          await rejects(area.set(at('bad'), undefined as unknown as BounceValue), 'TypeError', 'undefined');
          await rejects(area.set(at('bad'), (() => 1) as unknown as BounceValue), 'TypeError', 'a function');
          await rejects(area.set(at('bad'), 1n as unknown as BounceValue), 'TypeError', 'a bigint');
          await rejects(area.set(at('bad'), new Float32Array(2) as unknown as BounceValue), 'TypeError', 'a Float32Array');
          const cycle: { self?: unknown } = {};
          cycle.self = cycle;
          await rejects(area.set(at('bad'), cycle as BounceValue), 'TypeError', 'a cycle');
          same(await area.get(at('bad')), undefined, 'nothing was written');
          await area.set('é'.repeat(128), 1);
          await area.delete('é'.repeat(128));
        },
      ],
      [
        `${name}: a value over 1 MB rejects with QuotaExceededError and writes nothing`,
        async () => {
          await area.set(at('big'), 'small');
          await rejects(area.set(at('big'), 'x'.repeat(1 << 20)), 'QuotaExceededError', 'a 1 MB string plus its quotes');
          await rejects(area.set(at('big'), new Uint8Array((1 << 20) + 1)), 'QuotaExceededError', '1 MB and a byte');
          same(await area.get(at('big')), 'small', 'the value from before');
          await area.set(at('big'), new Uint8Array(1 << 20));
          await area.delete(at('big'));
        },
      ],
      [
        `${name}: 5 MB in all, then QuotaExceededError`,
        async () => {
          const mine = (await area.keys()).length;
          const megabyte = new Uint8Array((1 << 20) - 64);
          let stored = 0;
          let error: Error | null = null;
          for (let i = 0; i < 6 && !error; i++) {
            await area.set(at(`fill/${i}`), megabyte).then(
              () => stored++,
              (e: Error) => (error = e),
            );
          }
          for (const key of await area.keys(at('fill/'))) await area.delete(key);
          expect(error !== null, `stored ${stored} megabytes with ${mine} other keys, and none was refused`);
          same((error as Error).name, 'QuotaExceededError', 'the error');
          expect(stored >= 4 && stored <= 5, `stored ${stored} megabytes before the limit`);
        },
      ],
      [
        `${name}: onChange stays quiet for this document's own writes, and stops when asked`,
        async () => {
          const heard: string[] = [];
          const stop = area.onChange((key) => heard.push(key));
          expect(typeof stop === 'function', 'onChange returns a function');
          await area.set(at('own'), 1);
          await area.delete(at('own'));
          await sleep(300);
          stop();
          same(heard, [], 'changes heard');
        },
      ],
      [
        `${name}: a same-origin frame has bounce, and each document hears the other's writes`,
        async () => {
          const iframe = document.body.appendChild(el('iframe', { hidden: true }));
          try {
            const child = iframe.contentWindow as Window & typeof globalThis;
            const theirs = child.bounce;
            expect(theirs, 'the frame has no bounce');
            same(theirs.player, bounce.player, 'the frame’s player');
            const here: [string, unknown][] = [];
            const there: [string, unknown][] = [];
            const stops = [area.onChange((k, v) => here.push([k, v])), theirs[name].onChange((k, v) => there.push([k, v]))];
            await theirs[name].set(at('frame'), { from: 'frame' });
            await area.set(at('frame'), new Uint8Array([1, 2]));
            await theirs[name].delete(at('frame'));
            for (let i = 0; i < 40 && (here.length < 2 || there.length < 1); i++) await sleep(50);
            stops.forEach((stop) => stop());
            same(here, [[at('frame'), { from: 'frame' }], [at('frame'), undefined]], 'what this document heard');
            same(there.length, 1, 'changes the frame heard');
            expect(there[0][1] instanceof child.Uint8Array, 'the frame’s value is not a Uint8Array of its own window');
          } finally {
            iframe.remove();
          }
        },
      ],
      [
        `${name}: cleans up after itself`,
        async () => {
          for (const key of await area.keys(`storagetest/${run}/`)) await area.delete(key);
          same(await area.keys(`storagetest/${run}/`), [], 'keys left');
        },
      ],
    );
  }
  return list;
}

async function runChecks(bounce: Bounce, list: HTMLElement, summary: HTMLElement) {
  let failed = 0;
  for (const [name, run] of checks(bounce)) {
    const item = list.appendChild(el('li', { textContent: name }));
    try {
      await run();
      item.dataset.status = 'pass';
    } catch (e) {
      failed++;
      item.dataset.status = 'fail';
      item.append(` — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  summary.textContent = failed ? `${failed} failed` : 'All passed';
  summary.dataset.done = failed ? 'fail' : 'pass';
}

/** Try any call by hand, and watch changes from the other pane arrive. */
function workbench(bounce: Bounce) {
  const area = el('select', {}, [el('option', { textContent: 'shared' }), el('option', { textContent: 'storage' })]);
  const key = el('input', { placeholder: 'key', value: 'hello' });
  const value = el('input', { placeholder: 'value, as JSON', value: '{"from":"this pane"}' });
  const out = el('pre', { className: 'log' });
  const changes = el('pre', { className: 'log', id: 'changes' });
  const act = (label: string, run: (a: BounceArea) => Promise<unknown>) =>
    el('button', {
      textContent: label,
      onclick: () => {
        run(bounce[area.value as 'shared' | 'storage']).then(
          (result) => (out.textContent = `${label}: ${show(result)}`),
          (e: Error) => (out.textContent = `${label}: ${e.name}: ${e.message}`),
        );
      },
    });
  for (const name of ['storage', 'shared'] as const) {
    bounce[name].onChange((k, v) => {
      changes.textContent = `${new Date().toLocaleTimeString()}  ${name}  ${k} = ${show(v)}\n${changes.textContent}`.slice(0, 2000);
    });
  }
  return el('section', { className: 'card' }, [
    el('h2', { textContent: 'Try it' }),
    el('div', { className: 'row' }, [area, key, value]),
    el('div', { className: 'row' }, [
      act('get', (a) => a.get(key.value)),
      act('set', (a) => a.set(key.value, JSON.parse(value.value) as BounceValue)),
      act('delete', (a) => a.delete(key.value)),
      act('keys', (a) => a.keys(key.value || undefined)),
    ]),
    out,
    el('h2', { textContent: 'Changes from other documents' }),
    el('p', { className: 'empty', textContent: 'Open this page in the other pane and set a shared key there.' }),
    changes,
  ]);
}

// What `sdk/bounce.js` does where the page is not an app yet: ask to become one.
(window as { __bouncehouseOffer?: () => void }).__bouncehouseOffer?.();
const bounce = window.bounce;
root.append(el('h1', { textContent: 'Storage check' }));
if (!bounce) {
  root.append(
    el('p', { className: 'empty', id: 'absent', textContent: 'This page has no window.bounce: it is not an app yet. It has asked to be one: choose “Not saving” in the toolbar, and it reloads with one.' }),
  );
} else {
  const list = el('ol', { className: 'checks' });
  const summary = el('h2', { id: 'summary', textContent: 'Checking…' });
  root.append(
    el('section', { className: 'card player' }, [
      el('span', { className: 'avatar', textContent: bounce.player.avatar, style: `background:${bounce.player.color}` }),
      el('span', { textContent: `player ${bounce.player.id} · ${bounce.player.color}` }),
    ]),
    el('section', { className: 'card' }, [summary, list]),
    workbench(bounce),
  );
  void runChecks(bounce, list, summary);
}
root.append(el('p', {}, [el('a', { href: 'padtest.html', textContent: 'Controller check' })]));
