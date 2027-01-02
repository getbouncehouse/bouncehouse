// A stand-in for the Rust side of the toolbar: answers its commands from a
// `ToolbarState` held in memory and sends it back as the app does, so a story
// can be clicked through. Categories and time left are worked out as
// docs/specs/titles.md says; nothing is counted down.
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import type { Category, CategoryChoice, HistoryBlocked, HistoryPage, PaneName, PaneState, PersonSummary, Route, SplitName, ToolbarState } from '../src/api';
import { PANES, openPanes } from '../src/split';
import { START } from './fixtures';

/** What a story's backend starts from, and how it answers what the fixture alone cannot. */
export interface Backend {
  state: ToolbarState;
  /** Minutes each pane's player has spent today on what it plays, and on its category. */
  played?: Partial<Record<PaneName, { title: number; category: number }>>;
  /** The page title `page_title` answers. */
  pageTitle?: string;
  /** Commands that fail, with the message the toolbar shows. */
  failures?: Record<string, string>;
  /** What the right two digits are answered with. Without it, they are wrong. */
  match?: Omit<Extract<ToolbarState['family'], { step: 'match' }>, 'step' | 'joined'>;
  /** What a child's history answers, page by page. */
  history?: HistoryPage[];
  /** What they were kept from. */
  blocked?: HistoryBlocked[];
  /** Hears what Finish sent. */
  finished?: (args: Record<string, unknown>) => void;
}

const effective = (choice: CategoryChoice): Category => choice.own ?? choice.inherited;

/** Fills in what follows from the rest: inherited categories, limits and time left. */
function settle(state: ToolbarState, played: Backend['played']) {
  for (const pane of PANES) {
    const p = state[pane];
    if (p.category) p.category.inherited = state.categories.default;
    if (p.playing) {
      p.playing.category.inherited = p.category ? effective(p.category) : state.categories.default;
      const category = effective(p.playing.category);
      p.playing.categoryLimitMs = state.categories.limits[category];
      const spent = played?.[pane] ?? { title: 0, category: 0 };
      const left = [
        p.playing.ownLimitMs === null ? null : p.playing.ownLimitMs - spent.title * 60_000,
        p.playing.categoryLimitMs === null ? null : p.playing.categoryLimitMs - spent.category * 60_000,
      ].filter((ms): ms is number => ms !== null);
      p.playing.remainingMs = left.length ? Math.max(0, Math.min(...left)) : null;
    }
  }
}

const minutes = (m: unknown) => (m === null || m === undefined ? null : Number(m) * 60_000);

/** Answers the toolbar's commands for one story. Call again for the next. */
export function mockBackend(backend: Backend) {
  clearMocks();
  const state: ToolbarState = structuredClone(backend.state);
  // The route each pad was given: while its pane is closed it reaches an open one.
  const given = new Map(state.pads.map((pad) => [pad.id, pad.route]));
  const reach = () => {
    const open = openPanes(state.split);
    for (const pad of state.pads) {
      const route = given.get(pad.id)!;
      pad.route = route === 'off' || route === 'all' ? route : open[PANES.indexOf(route) % open.length];
    }
  };
  reach();
  settle(state, backend.played);
  const push = () => {
    reach();
    settle(state, backend.played);
    void emit('state', structuredClone(state));
  };
  let nextPerson = 1;

  mockIPC(
    (cmd, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      const failure = backend.failures?.[cmd];
      if (failure) throw failure;
      const pane = args.pane as PaneName;
      const p: PaneState | undefined = pane ? state[pane] : undefined;
      switch (cmd) {
        case 'get_state':
          return structuredClone(state);
        case 'page_title':
          return backend.pageTitle ?? 'A page';
        case 'navigate':
          p!.url = String(args.address).includes('://') ? String(args.address) : `https://${String(args.address)}/`;
          break;
        case 'pane_history':
          return;
        case 'set_route':
          given.set(Number(args.pad), args.route as Route);
          break;
        case 'set_pointer': {
          const pad = state.pads.find((x) => x.id === args.pad);
          if (pad) pad.pointer = Boolean(args.pointer);
          break;
        }
        case 'add_app':
          Object.assign(p!, { app: backend.pageTitle ?? 'A page', offered: false, category: { own: null, inherited: state.categories.default } });
          break;
        case 'remove_app':
          Object.assign(p!, { app: null, category: null, request: null, playing: null });
          break;
        case 'switch_person':
          p!.person = Number(args.person);
          push();
          return true;
        case 'check_family':
          return;
        case 'read_history':
          return backend.history![Number(args.before ?? 0)];
        case 'read_blocked':
          return { blocked: backend.blocked ?? [], before: null };
        case 'star_page':
          p!.starred = Boolean(args.isStarred);
          break;
        case 'open_start':
          Object.assign(p!, { url: START, starred: null });
          break;
        case 'leave_person':
          p!.person = null;
          break;
        case 'start_joining':
          state.family = { joined: false, step: 'scan', url: 'https://bouncehou.se/join#a-code' };
          break;
        case 'cancel_joining':
          state.family = { joined: state.family.joined, step: 'none' };
          break;
        case 'send_digits':
          state.family = backend.match ? { joined: false, step: 'match', ...backend.match } : { joined: false, step: 'failed', why: 'wrong', message: 'That is not the number.' };
          break;
        case 'finish_joining':
          backend.finished?.(args.chosen as Record<string, unknown>);
          state.family = { joined: true, step: 'none' };
          for (const each of PANES) state[each].person = null;
          break;
        case 'ask_to_open':
          p!.opening = { person: Number(args.person), url: 'https://bouncehou.se/open#a-code', error: null };
          break;
        case 'cancel_opening':
          p!.opening = null;
          break;
        case 'request_person':
          return;
        case 'add_person': {
          const added: PersonSummary = { id: 100 + nextPerson, nickname: `Player ${state.people.length + 1}`, color: '#2c9a4b', avatar: '🐢', opens: 'click', hasHistory: false };
          nextPerson += 1;
          state.people.push(added);
          p!.person = added.id;
          break;
        }
        case 'set_person': {
          const person = state.people.find((x) => x.id === p!.person)!;
          for (const key of ['nickname', 'avatar', 'color'] as const) {
            if (typeof args[key] === 'string') person[key] = args[key] as string;
          }
          break;
        }
        case 'allow_title':
          p!.request = null;
          break;
        case 'dismiss_title':
          p!.request = null;
          break;
        case 'set_title_limit':
          p!.playing!.ownLimitMs = minutes(args.limitMinutes);
          break;
        case 'set_title_category':
          p!.playing!.category.own = (args.category as Category | null) ?? null;
          break;
        case 'set_app_category':
          p!.category!.own = (args.category as Category | null) ?? null;
          break;
        case 'set_default_category':
          state.categories.default = args.category as Category;
          break;
        case 'set_category_limit':
          state.categories.limits[args.category as Category] = minutes(args.limitMinutes);
          break;
        case 'disallow_title':
          p!.playing = null;
          break;
        case 'toggle_screens':
          state.screens = !state.screens;
          break;
        case 'close_screens':
          state.screens = false;
          break;
        case 'approve_update':
          state.update!.status = 'downloading';
          break;
        case 'set_split':
          state.split = args.split as SplitName;
          state.screens = false;
          break;
        default:
          // Event plumbing is answered by the mocks themselves.
          return;
      }
      push();
    },
    { shouldMockEvents: true },
  );
}
