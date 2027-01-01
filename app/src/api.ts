import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

/** The panes, in the order a split opens them. The first two keep the names they had when there were only two. */
export type PaneName = 'left' | 'right' | 'third' | 'fourth';
export type Route = 'off' | PaneName | 'all';
/** How the window is split: `SPLITS` in split.ts says what each looks like. */
export type SplitName = 'one' | 'cols2' | 'rows2' | 'cols3' | 'big-left' | 'big-right' | 'big-top' | 'big-bottom' | 'cols4' | 'grid';

export interface PadSummary {
  identity?: string | null;
  id: number;
  name: string;
  /** Where it reaches now: an open pane, all of them, or none. */
  route: Route;
  /** Whether it is being a mouse in the panes it is routed to. */
  pointer: boolean;
}

export type Category = 'candy' | 'veggies';

/** Something's category: its own, when a parent picked one, or else what it inherits. */
export interface CategoryChoice {
  own: Category | null;
  inherited: Category;
}

/** A person: a nickname, a CSS hex color and a one-character avatar. */
export interface PersonSummary {
  id: number;
  nickname: string;
  color: string;
  avatar: string;
  /** What puts a pane on it: a press, an adult's phone or a child's card. */
  opens: 'click' | 'phone' | 'card';
  /** Whether their history is kept: a child's, in a family. */
  hasHistory: boolean;
}

/** One page a child was on, from when it showed until it changed. */
export interface HistoryVisit {
  startedMs: number;
  deviceId: number;
  visitId: number;
  activeMs: number;
  site: { id: number; domain: string };
  /** Null: a page for signing in. */
  url: string | null;
  title: string | null;
}

/** Some of a child's history, newest first. */
export interface HistoryPage {
  visits: HistoryVisit[];
  /** What asks for the visits that follow. Null: there are none. */
  before: unknown;
  /** Time on each site over the last 7 days, most first. Only in the first page. */
  time: { totalMs: number; sites: { id: number; domain: string; activeMs: number; visits: number }[] } | null;
  /** Where the family was, from each moment. */
  timeZones: { fromMs: number; name: string }[];
  /** Whether this is from this computer alone. */
  here: boolean;
}

/** A page a child was kept from, as server/worker/history.ts tells of it. */
export interface HistoryBlocked {
  blockedMs: number;
  deviceId: number;
  blockedId: number;
  site: string;
  url: string | null;
  /** 1: in no activity. 2: a block. 3: kid safe. */
  reason: 1 | 2 | 3;
  times: number;
  /** The activity they were in. */
  activity: string | null;
}

export interface PaneState {
  url: string;
  /** Who is in this pane. Null while it asks who is playing. */
  person: number | null;
  /** The title of the app this pane's page is in, if it is in one. */
  app: string | null;
  /** Whether this pane's page, in no app, has asked to save here. */
  offered: boolean;
  /** The origin of that app, or of this pane's page. */
  origin: string | null;
  /** The category of the app this pane's page is in. */
  category: CategoryChoice | null;
  /** The title this pane's page asked a parent to allow. */
  request: string | null;
  /** The title this pane's page is playing: its category, its own daily limit and its category's, and what is left today of whichever is less. */
  playing: { name: string; category: CategoryChoice; ownLimitMs: number | null; categoryLimitMs: number | null; remainingMs: number | null } | null;
  /** Whether the child here starred this page. Null: there is nothing to star. */
  starred: boolean | null;
  /** Whether this pane is on a temporary profile, its own having failed to open. */
  temporary: boolean;
  /** The adult's profile this pane, with nobody in it, is asking to open: what its QR code holds once the server has said, or why it didn't open. */
  opening: { person: number; url: string | null; error: string | null } | null;
}

/** Someone in the family already. */
export interface FamilyPerson {
  id: number;
  name: string;
  avatar: string;
  color: string;
  isChild: boolean;
}

/** A profile on a computer that is joining, and what tells an adult whose it was. */
export interface HereProfile {
  id: number;
  nickname: string;
  avatar: string;
  color: string;
  playedMs: number | null;
  saves: number;
  /** The sites it spent longest on, with the milliseconds there. */
  sites: [domain: string, ms: number][];
}

/** Someone as the adult made them on the screen. */
export interface Made {
  name: string;
  avatar: string;
  color: string;
}

/** An adult to invite by email. */
export interface Invitee {
  name: string;
  email: string;
  makesAdmin: boolean;
}

/** All an adult chose as the computer joined. */
export interface Chosen {
  /** The adult, if they are new to the family. */
  you: Made | null;
  children: Made[];
  /** People already in the family, who were changed. */
  changed: (Made & { id: number })[];
  invitations: Invitee[];
  /** Whose each profile kept is. The rest are deleted. */
  keep: [profile: number, whose: Whose][];
}

/** Whose a profile is: the adult joining, someone in the family already, or a child being added, by their place in the list. */
export type Whose = 'you' | { known: number } | { new: number };

/** Where joining a family stands. `waiting`: there was no answer, and it is being asked again. */
export type FamilyState =
  | { step: 'none' | 'starting' | 'digits' | 'left' }
  | { step: 'scan'; url: string }
  | { step: 'notInvited'; names: string[] }
  | { step: 'checking' | 'finishing'; waiting: boolean }
  | { step: 'match'; you: number | null; name: string; isAdmin: boolean; people: FamilyPerson[]; profiles: HereProfile[]; message: string | null }
  | { step: 'failed'; why: 'ended' | 'wrong' | 'offline' | 'refused'; message: string };

/** One thing that isn't working, written for a parent. */
export interface Problem {
  /** A stable code to search the issues for, like `BH-STORE-OPEN`. */
  code: string;
  /** The pane it is about, if one. */
  pane: PaneName | null;
  /** What isn't working, in a few words. */
  title: string;
  /** What still works, and what was kept. */
  body: string;
  /** What to paste into an issue. */
  details: string;
  /** The issue search for the code. */
  search: string;
}

/** Each pane by its name: while it is closed, who is in it and nothing of a page. */
export interface ToolbarState extends Record<PaneName, PaneState> {
  pads: PadSummary[];
  /** Everyone, oldest first. */
  people: PersonSummary[];
  split: SplitName;
  /** Whether the panel that picks a split is open. */
  screens: boolean;
  /** The category of an app without its own, and each category's daily limit. */
  categories: { default: Category; limits: Record<Category, number | null> };
  /** False while the store could not be opened: nothing is kept. */
  saving: boolean;
  /** What isn't working, oldest first. */
  problems: Problem[];
  /** A newer version of the app, once a check has found one: not asked for, downloading, or installed as the app closes. */
  update: { version: string; status: 'available' | 'downloading' | 'ready' } | null;
  /** Whether this computer is in a family, and the step of joining one that covers the panes. */
  family: { joined: boolean } & FamilyState;
}

export const getState = () => invoke<ToolbarState>('get_state');
export const setPadAppearance = (pad: number, family: string, fill: string) => invoke<void>('set_pad_appearance', { pad, family, fill });
export const setRoute = (pad: number, route: Route) => invoke<void>('set_route', { pad, route });
/** Makes a pad a mouse in the panes it is routed to, or a pad again. */
export const setPointer = (pad: number, pointer: boolean) => invoke<void>('set_pointer', { pad, pointer });
export const navigate = (pane: PaneName, address: string) => invoke<void>('navigate', { pane, address });
export const paneHistory = (pane: PaneName, action: 'back' | 'forward' | 'reload') =>
  invoke<void>('pane_history', { pane, action });
export const pageTitle = (pane: PaneName) => invoke<string>('page_title', { pane });
export const addApp = (pane: PaneName) => invoke<void>('add_app', { pane });
export const removeApp = (pane: PaneName) => invoke<void>('remove_app', { pane });
/** Changes the person in a pane. */
export const setPerson = (pane: PaneName, edit: { nickname?: string; color?: string; avatar?: string }) =>
  invoke<void>('set_person', { pane, ...edit });
/** Puts another person in a pane. False: they need a card by now. */
export const switchPerson = (pane: PaneName, person: number) => invoke<boolean>('switch_person', { pane, person });
/** Makes a person and puts them in a pane. */
export const addPerson = (pane: PaneName) => invoke<void>('add_person', { pane });
/** Ends what a pane is showing, and asks there who is playing. */
export const leavePerson = (pane: PaneName) => invoke<void>('leave_person', { pane });
/** Shows a QR code to join a family with. */
export const startJoining = () => invoke<void>('start_joining');
/** Leaves the screens for joining. */
export const cancelJoining = () => invoke<void>('cancel_joining');
export const sendDigits = (digits: string) => invoke<void>('send_digits', { digits });
export const finishJoining = (chosen: Chosen) => invoke<void>('finish_joining', { chosen });
/** Asks for the family's news now, without waiting for it. */
export const checkFamily = () => invoke<void>('check_family');
/** The history of the child in a pane. */
export const readHistory = (pane: PaneName, before: unknown = null) => invoke<HistoryPage>('read_history', { pane, before });
/** What the child in a pane was kept from, newest first. */
export const readBlocked = (pane: PaneName, before: unknown = null) => invoke<{ blocked: HistoryBlocked[]; before: unknown }>('read_blocked', { pane, before });
/** Stars the page in a pane for the child there, or takes its star away. */
export const starPage = (pane: PaneName, isStarred: boolean) => invoke<void>('star_page', { pane, isStarred });
/** Puts a pane back on its start page. */
export const openStart = (pane: PaneName) => invoke<void>('open_start', { pane });
/** Asks the family's admins to add someone: an adult has an address. */
export const requestPerson = (name: string, email: string | null) => invoke<void>('request_person', { name, email });
/** Asks for an adult's profile in a pane, which their phone opens. */
export const askToOpen = (pane: PaneName, person: number) => invoke<void>('ask_to_open', { pane, person });
export const cancelOpening = (pane: PaneName) => invoke<void>('cancel_opening', { pane });
/** Opens the profile of the child whose card says this. */
export const showCard = (pane: PaneName, text: string) => invoke<void>('show_card', { pane, text });
export const onPadPress = (handler: (id: number) => void) =>
  listen<number>('pad-press', (event) => handler(event.payload));
export const onState = (handler: (state: ToolbarState) => void): Promise<UnlistenFn> =>
  listen<ToolbarState>('state', (event) => handler(event.payload));
export const allowTitle = (pane: PaneName, category: Category | null, limitMinutes: number | null) =>
  invoke<void>('allow_title', { pane, category, limitMinutes });
export const setTitleCategory = (pane: PaneName, category: Category | null) => invoke<void>('set_title_category', { pane, category });
export const setAppCategory = (pane: PaneName, category: Category | null) => invoke<void>('set_app_category', { pane, category });
export const setDefaultCategory = (category: Category) => invoke<void>('set_default_category', { category });
export const setCategoryLimit = (category: Category, limitMinutes: number | null) => invoke<void>('set_category_limit', { category, limitMinutes });
export const dismissTitle = (pane: PaneName) => invoke<void>('dismiss_title', { pane });
export const setTitleLimit = (pane: PaneName, limitMinutes: number | null) => invoke<void>('set_title_limit', { pane, limitMinutes });
export const disallowTitle = (pane: PaneName) => invoke<void>('disallow_title', { pane });
/** Opens the panel that picks how the window is split, or closes it. */
export const toggleScreens = () => invoke<void>('toggle_screens');
/** Closes that panel. `refocus` gives the keyboard back to the toolbar. */
export const closeScreens = (refocus: boolean) => invoke<void>('close_screens', { refocus });
/** Splits the window another way, which closes the panel. */
export const setSplit = (split: SplitName) => invoke<void>('set_split', { split });
/** Gives a pane's bar this height, out of the pane's own room. Zero restores its usual height. */
export const growBar = (pane: PaneName, height: number) => invoke<void>('grow_bar', { pane, height });
/** Moves the panes down while the toolbar shows what isn't working. */
export const showReport = (open: boolean) => invoke<void>('show_report', { open });
/** Opens the issue search for a problem's code in the system browser. */
export const openIssueSearch = (code: string) => invoke<void>('open_issue_search', { code });
/** Downloads the update on offer, which installs as the app closes. */
export const approveUpdate = () => invoke<void>('approve_update');
/** Installs the downloaded update now, and opens the app again. */
export const restartToUpdate = () => invoke<void>('restart_to_update');
/** Puts a problem's details on the system clipboard. */
export const copyDetails = (problem: Problem) => invoke<void>('copy_details', { code: problem.code, pane: problem.pane });
