import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { displayAddress } from './address';
import { chipTitle, nicknameEdit, paneProfile, panesOn, sharesProfile } from './profiles';
import { ISSUES, TEMPORARY_TITLE, copyText, noticeTitle, padsHint, problemTitle } from './report';
import { barAtBottom, numbered, openPanes, paneLetter, paneText, paneTitle, splitOf, thePane } from './split';
import { Empty, Joining } from './family/Family';
import { Titlebar, thisPlatform, type Platform } from './Titlebar';
import {
  addApp,
  addProfile,
  copyDetails,
  allowTitle,
  disallowTitle,
  dismissTitle,
  setTitleLimit,
  setTitleCategory,
  setAppCategory,
  setDefaultCategory,
  setCategoryLimit,
  getState,
  growBar,
  navigate,
  openIssueSearch,
  pageTitle,
  onState,
  paneHistory,
  removeApp,
  setPointer,
  setProfile,
  setRoute,
  showReport,
  switchProfile,
  leaveProfile,
  startJoining,
  type Category,
  type CategoryChoice,
  type PadSummary,
  type PaneName,
  type PaneState,
  type Problem,
  type ProfileSummary,
  type Route,
  type SplitName,
  type ToolbarState,
} from './api';

/** The routes a pad may be given, and which of them its own shows as. With one pane, any but off reaches it. */
function routes(split: SplitName): { route: Route; label: string; title: string; is: Route[] }[] {
  const off = { route: 'off' as const, label: 'Off', title: 'No pane', is: ['off' as const] };
  if (split === 'one') return [{ route: 'left', label: 'On', title: 'Plays here', is: ['left', 'all'] }, off];
  const to = openPanes(split).map((pane) => ({ route: pane, label: paneLetter(split, pane), title: paneTitle(split, pane), is: [pane] as Route[] }));
  if (numbered(split)) return [...to, { route: 'all', label: 'All', title: 'Every screen', is: ['all'] }, off];
  return [to[0], { route: 'all', label: 'Both', title: 'Both panes', is: ['all'] }, to[1], off];
}

/** Calls `onClose` when Escape is pressed. */
function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

/** Whose pane this is: the profile's avatar ringed in its color, with its nickname. It opens the player list. */
function ProfileChip({ where, profile, shared, temporary, onOpen }: { where: string; profile: ProfileSummary; shared: boolean; temporary: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={`profile${shared ? ' shared' : ''}${temporary ? ' temporary' : ''}`}
      style={{ color: profile.color }}
      aria-label={`${where} player: ${profile.nickname}${temporary ? ', temporary' : ''}`}
      title={temporary ? `${TEMPORARY_TITLE} ${chipTitle(profile, shared)}` : chipTitle(profile, shared)}
      onClick={onOpen}
    >
      <span className="avatar">{profile.avatar}</span>
      <span className="nickname">{profile.nickname}</span>
    </button>
  );
}

/** A text field that saves when it is left or Enter is pressed, and Escape puts back. */
function EditField({ label, title, className, value, onSave }: { label: string; title: string; className: string; value: string; onSave: (draft: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className={className}
      aria-label={label}
      title={title}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => {
        if (draft !== null) onSave(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(null);
          event.stopPropagation();
        }
      }}
    />
  );
}

/**
 * Who a pane is: every profile to switch to, a new one to add, and the
 * current one's nickname, avatar and color to change.
 */
function PlayerPanel({ pane, state, onClose }: { pane: PaneName; state: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEscape(onClose);
  const current = paneProfile(state, pane);
  const run = (action: Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void action.catch((e: unknown) => setError(String(e))).finally(() => setBusy(false));
  };
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The native event: it fires once the picker closes, React's on every drag.
    // The picker is keyed by the color, so a saved color is a new input to listen to.
    const input = picker.current;
    if (!input) return;
    const commit = () => run(setProfile(pane, { color: input.value }));
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [pane, current?.id, current?.color]);
  return (
    <section className="panel profiles" role="dialog" aria-label={`${paneText(state.split, pane)} player`}>
      {state.family.joined ? (
        <button type="button" disabled={busy} title="This page closes, and the pane asks who is playing" onClick={() => run(leaveProfile(pane))}>
          Someone else is playing
        </button>
      ) : (
      <div className="profile-list" role="group" aria-label="Players">
        {state.profiles.map((profile) => (
          <button
            key={profile.id}
            type="button"
            className="player"
            style={{ borderColor: profile.color }}
            aria-pressed={profile.id === current?.id}
            disabled={busy}
            title={profile.id === current?.id ? `${profile.nickname} is in this pane` : `Switch this pane to ${profile.nickname}`}
            onClick={() => profile.id !== current?.id && run(switchProfile(pane, profile.id))}
          >
            <span>{profile.avatar}</span>
            <span className="nickname">{profile.nickname}</span>
            {panesOn(state, profile.id).map((on) => (
              <span key={on} className="on-pane" title={`In ${thePane(state.split, on)}`}>
                {state.split === 'one' ? 'Here' : paneLetter(state.split, on)}
              </span>
            ))}
          </button>
        ))}
        <button type="button" className="player add" disabled={busy} title="A new player, with sign-ins and saves of their own, in this pane" onClick={() => run(addProfile(pane))}>
          ＋ Add a player
        </button>
      </div>
      )}
      {error ? (
        <span className="prompt-error" title={error}>
          {error}
        </span>
      ) : (
        current && (
          <span className="profile-edit" key={current.id}>
            {/* In a family, an adult changes a name on their phone. */}
            {!state.family.joined && (
              <EditField
                className="nickname-field"
                label="Nickname"
                title="Nickname"
                value={current.nickname}
                onSave={(draft) => {
                  const nickname = nicknameEdit(draft, current.nickname);
                  if (nickname !== null) run(setProfile(pane, { nickname }));
                }}
              />
            )}
            <EditField
              className="avatar-field"
              label="Avatar"
              title="Avatar: any one character"
              value={current.avatar}
              onSave={(draft) => draft !== current.avatar && run(setProfile(pane, { avatar: draft }))}
            />
            <input ref={picker} type="color" aria-label="Color" title="Color" defaultValue={current.color} key={current.color} />
          </span>
        )
      )}
      <button type="button" autoFocus onClick={onClose}>
        Done
      </button>
    </section>
  );
}

/** Which question a pane's bar is asking, about that pane's page. */
interface Prompt {
  pane: PaneName;
  /** allow, stop: saving. title-allow, title-limit: a title the page asked for, or is playing. */
  kind: 'allow' | 'stop' | 'title-allow' | 'title-limit';
  title: string;
}

/** The daily limits a parent picks from, in minutes; `null` is no limit. */
const LIMITS: (number | null)[] = [15, 30, 60, 120, null];
const limitLabel = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${minutes / 60} h`);

const CATEGORY: Record<Category, { emoji: string; name: string; label: string }> = {
  candy: { emoji: '🍬', name: 'Candy', label: '🍬 Candy' },
  veggies: { emoji: '🥦', name: 'Veggies', label: '🥦 Veggies' },
};

/** How a category choice reads: inheriting says so, so it never looks like a parent's pick. */
const choiceText = (choice: CategoryChoice) =>
  choice.own === null ? `${CATEGORY[choice.inherited].name}, by default` : `${CATEGORY[choice.own].name}, picked by a parent`;

/** A category's emoji, dimmed when it is inherited rather than picked. */
function CategoryMark({ choice }: { choice: CategoryChoice }) {
  const category = choice.own ?? choice.inherited;
  return (
    <span className={choice.own === null ? 'category inherited' : 'category'} title={choiceText(choice)}>
      {CATEGORY[category].emoji}
    </span>
  );
}

/** Picks a category, or "Default", which inherits and says what that is now. */
function CategorySelect({ label, choice, onPick }: { label: string; choice: CategoryChoice; onPick: (category: Category | null) => void }) {
  return (
    <select aria-label={label} title={label} value={choice.own ?? ''} onChange={(event) => onPick((event.target.value || null) as Category | null)}>
      <option value="">Default: {CATEGORY[choice.inherited].label}</option>
      <option value="candy">{CATEGORY.candy.label}</option>
      <option value="veggies">{CATEGORY.veggies.label}</option>
    </select>
  );
}

/** Picks a daily limit in minutes, or none. Each option names what it limits, as `prefix` does. */
function LimitSelect({ label, prefix, none, ms, onPick }: { label: string; prefix: string; none: string; ms: number | null; onPick: (minutes: number | null) => void }) {
  const current = ms === null ? '' : String(Math.round(ms / 60_000));
  const options = LIMITS.filter((m): m is number => m !== null);
  if (current !== '' && !options.includes(Number(current))) options.push(Number(current));
  return (
    <select aria-label={label} title={label} value={current} onChange={(event) => onPick(event.target.value === '' ? null : Number(event.target.value))}>
      <option value="">{none}</option>
      {options.sort((a, b) => a - b).map((minutes) => (
        <option key={minutes} value={String(minutes)}>
          {prefix}
          {limitLabel(minutes)} a day
        </option>
      ))}
    </select>
  );
}

/** What a pane's page asked to play, or is playing and how long is left. */
function TitleChip({ pane, state, onPrompt }: { pane: PaneName; state: PaneState; onPrompt: (prompt: Prompt) => void }) {
  if (state.request !== null) {
    return (
      <button type="button" className="save warn" aria-label={`Wants “${state.request}”`} title={`This page asks to play “${state.request}”`} onClick={() => onPrompt({ pane, kind: 'title-allow', title: state.request! })}>
        ⚠<span className="wide"> Wants “{state.request}”</span>
      </button>
    );
  }
  const { playing } = state;
  if (playing === null) return null;
  const left = playing.remainingMs === null ? 'no limit' : `${Math.ceil(playing.remainingMs / 60_000)} min left`;
  return (
    <button type="button" className="save" aria-label={`${playing.name}: ${left}`} title={`“${playing.name}”, ${choiceText(playing.category)}: ${left} today`} onClick={() => onPrompt({ pane, kind: 'title-limit', title: playing.name })}>
      <CategoryMark choice={playing.category} /> ⏱{playing.remainingMs !== null && ` ${Math.ceil(playing.remainingMs / 60_000)} min`}
      <span className="wide">{playing.remainingMs === null ? ' no limit' : ' left'}</span>
    </button>
  );
}

/** A parent allows a title in a category, with a daily limit of its own or none, or changes or ends one being played. */
function TitlePromptBar({ prompt, state, toolbar, onClose }: { prompt: Prompt; state: PaneState; toolbar: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<Category | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  useEscape(onClose);
  const fail = (e: unknown) => setError(String(e));
  const run = (work: Promise<void>) => void work.then(onClose, fail);
  const stay = (work: Promise<void>) => void work.then(() => setError(null), fail);
  const { playing } = state;
  const appCategory = state.category ? (state.category.own ?? state.category.inherited) : toolbar.categories.default;
  if (prompt.kind === 'title-allow' || playing === null) {
    const choice: CategoryChoice = { own: category, inherited: appCategory };
    const headline = `“${prompt.title}” is waiting for a parent.`;
    const detail =
      error ?? `${state.app ?? 'This page'} asks to play it. “Default” follows ${state.app ?? 'the site'}. Its own limit is on top of its category’s. It’s for a parent to answer.`;
    return (
      <section className="panel prompt" role="alertdialog" aria-label={headline}>
        <div className="prompt-text">
          <strong>{headline}</strong>
          <span className={error ? 'prompt-error' : undefined} title={detail}>
            {detail}
          </span>
        </div>
        <span className="limits">
          <CategorySelect label="Category" choice={choice} onPick={setCategory} />
          <LimitSelect label="Its own daily limit" prefix="Own limit: " none="No own limit" ms={limit === null ? null : limit * 60_000} onPick={setLimit} />
        </span>
        <button type="button" className="primary" onClick={() => run(allowTitle(prompt.pane, category, limit))}>
          I’m a parent, allow
        </button>
        <button type="button" autoFocus onClick={() => run(dismissTitle(prompt.pane))}>
          Not now
        </button>
      </section>
    );
  }
  const current = playing.category.own ?? playing.category.inherited;
  const headline = `“${prompt.title}”: ${choiceText(playing.category)}`;
  const detail =
    error ?? 'Limits are for each player, each day; the lesser one counts. Changes are for a parent. Stopping asks the player to stop and forgets today’s time.';
  return (
    <section className="panel prompt" role="alertdialog" aria-label={headline}>
      <div className="prompt-text">
        <strong>{headline}</strong>
        <span className={error ? 'prompt-error' : undefined} title={detail}>
          {detail}
        </span>
      </div>
      <span className="limits">
        <CategorySelect label="Category" choice={playing.category} onPick={(c) => stay(setTitleCategory(prompt.pane, c))} />
        <LimitSelect label="Its own daily limit" prefix="Own limit: " none="No own limit" ms={playing.ownLimitMs} onPick={(m) => stay(setTitleLimit(prompt.pane, m))} />
        <LimitSelect
          label={`Daily limit for all ${CATEGORY[current].label}`}
          prefix={`${CATEGORY[current].label}: `}
          none={`${CATEGORY[current].label}: no limit`}
          ms={playing.categoryLimitMs}
          onPick={(m) => stay(setCategoryLimit(current, m))}
        />
      </span>
      <button type="button" className="danger" onClick={() => run(disallowTitle(prompt.pane))}>
        Stop allowing
      </button>
      <button type="button" autoFocus onClick={onClose}>
        Close
      </button>
    </section>
  );
}

/** Whether this pane's page saves to Bounce House: a warning while it has asked and nobody agreed. */
function SaveChip({ pane, state, onPrompt }: { pane: PaneName; state: PaneState; onPrompt: (prompt: Prompt) => void }) {
  const { app } = state;
  if (app !== null) {
    return (
      <button type="button" className="save" aria-label="Saving" title={`“${app}” saves progress in Bounce House`} onClick={() => onPrompt({ pane, kind: 'stop', title: app })}>
        {state.category && <CategoryMark choice={state.category} />} 💾<span className="wide"> Saving</span>
      </button>
    );
  }
  if (!state.offered) return null;
  const ask = () =>
    void pageTitle(pane).then(
      (title) => onPrompt({ pane, kind: 'allow', title }),
      () => {},
    );
  return (
    <button type="button" className="save warn" aria-label="Not saving" title="This page has asked to save progress in Bounce House" onClick={ask}>
      ⚠<span className="wide"> Not saving</span>
    </button>
  );
}

/** The question about saving. */
function PromptBar({ prompt, state, toolbar, onClose }: { prompt: Prompt; state: PaneState; toolbar: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<Category | null>(null);
  useEscape(onClose);
  const allow = prompt.kind === 'allow';
  const page = `“${prompt.title}”${state.origin ? ` (${state.origin})` : ''}`;
  const headline = allow ? 'Progress on this page isn’t being saved to Bounce House.' : `${page} saves your progress in Bounce House.`;
  const detail = allow
    ? `${page} has asked to save it here. A parent needs to allow this. The page will see each player’s avatar and color, never a name or contact info. It reloads to turn this on.`
    : 'It sees each player’s avatar and color, never a name or contact info. Stopping is for a parent: it deletes everything this page saved, for every player.';
  const fail = (e: unknown) => setError(String(e));
  const stay = (work: Promise<void>) => void work.then(() => setError(null), fail);
  const act = () =>
    void (allow ? addApp(prompt.pane).then(() => (category === null ? undefined : setAppCategory(prompt.pane, category))) : removeApp(prompt.pane)).then(onClose, fail);
  const { categories } = toolbar;
  const choice: CategoryChoice = allow ? { own: category, inherited: categories.default } : (state.category ?? { own: null, inherited: categories.default });
  const shown = choice.own ?? choice.inherited;
  return (
    <section className="panel prompt" role="alertdialog" aria-label={headline}>
      <div className="prompt-text">
        <strong>{headline}</strong>
        <span className={error ? 'prompt-error' : undefined} title={error ?? detail}>
          {error ?? detail}
        </span>
      </div>
      <span className="limits">
        <CategorySelect label="This site’s category" choice={choice} onPick={(c) => (allow ? setCategory(c) : stay(setAppCategory(prompt.pane, c)))} />
        {!allow && (
          <>
            <select
              aria-label="Sites without their own category"
              title="Sites without their own category"
              value={categories.default}
              onChange={(event) => stay(setDefaultCategory(event.target.value as Category))}
            >
              <option value="candy">Sites default to {CATEGORY.candy.label}</option>
              <option value="veggies">Sites default to {CATEGORY.veggies.label}</option>
            </select>
            <LimitSelect
              label={`Daily limit for all ${CATEGORY[shown].label}`}
              prefix={`${CATEGORY[shown].label}: `}
              none={`${CATEGORY[shown].label}: no limit`}
              ms={categories.limits[shown]}
              onPick={(m) => stay(setCategoryLimit(shown, m))}
            />
          </>
        )}
      </span>
      <button type="button" className={allow ? 'primary' : 'danger'} onClick={act}>
        {allow ? 'I’m a parent, save progress' : 'I’m a parent, stop and delete saved progress'}
      </button>
      <button type="button" autoFocus onClick={onClose}>
        {allow ? 'Not now' : 'Close'}
      </button>
    </section>
  );
}

/** One problem, for a parent: what isn't working, what still does, and what to do. */
function ProblemReport({ problem, split }: { problem: Problem; split: SplitName }) {
  const details = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const search = (event: MouseEvent) => {
    event.preventDefault();
    void openIssueSearch(problem.code);
  };
  return (
    <article className="problem">
      <p>
        <strong>{problemTitle(problem, split)}</strong> {problem.body}
      </p>
      <p>
        Go to{' '}
        <a href={problem.search} onClick={search}>
          {ISSUES}
        </a>{' '}
        and search for{' '}
        <a href={problem.search} onClick={search}>
          <code>{problem.code}</code>
        </a>
        . There may already be a fix. If not, open an issue and paste this:
      </p>
      <div className="details">
        <textarea ref={details} readOnly aria-label={`Details for ${problem.code}`} value={problem.details} rows={problem.details.split('\n').length} />
        <button type="button" onClick={() => void copyText(() => copyDetails(problem), details.current).then(setCopied)}>
          {copied === null ? 'Copy details' : copied ? 'Copied' : 'Selected: press Ctrl+C or ⌘C'}
        </button>
      </div>
    </article>
  );
}

/** What isn't working, under the title bar: the panes move down for it while it shows. */
function ReportBar({ problems, split, onClose }: { problems: Problem[]; split: SplitName; onClose: () => void }) {
  useEscape(onClose);
  useEffect(() => {
    void showReport(true);
    return () => void showReport(false);
  }, []);
  return (
    <section className="report" role="dialog" aria-label="What isn’t working">
      <div className="problems">
        {problems.map((problem) => (
          <ProblemReport key={`${problem.code} ${problem.pane ?? ''}`} problem={problem} split={split} />
        ))}
      </div>
      <button type="button" autoFocus onClick={onClose}>
        Done
      </button>
    </section>
  );
}

interface AddressBarProps {
  pane: PaneName;
  split: SplitName;
  state: PaneState | null;
  profile: ProfileSummary | null;
  /** Whether another pane is on this profile too. */
  shared: boolean;
  onPrompt: (prompt: Prompt) => void;
  onProfiles: () => void;
}

function AddressBar({ pane, split, state, profile, shared, onPrompt, onProfiles }: AddressBarProps) {
  const url = state?.url ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = draft ?? displayAddress(url);
  return (
    <form
      className={`address${error ? ' address-error' : ''}`}
      onSubmit={(event) => {
        event.preventDefault();
        navigate(pane, shown).then(
          () => {
            setDraft(null);
            setError(null);
            (document.activeElement as HTMLElement | null)?.blur();
          },
          (e: unknown) => setError(String(e)),
        );
      }}
    >
      {numbered(split) && <strong className="number">{paneLetter(split, pane)}</strong>}
      {profile && <ProfileChip where={paneText(split, pane)} profile={profile} shared={shared} temporary={state?.temporary ?? false} onOpen={onProfiles} />}
      <button type="button" className="icon" title="Back" onClick={() => paneHistory(pane, 'back')}>
        ‹
      </button>
      <button type="button" className="icon" title="Reload" onClick={() => paneHistory(pane, 'reload')}>
        ↻
      </button>
      <input
        aria-label={`${paneText(split, pane)} address`}
        placeholder="Type an address"
        spellCheck={false}
        value={shown}
        title={error ?? undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onFocus={(event) => event.target.select()}
        onBlur={() => {
          if (!error) setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setDraft(null);
            setError(null);
            event.currentTarget.blur();
          }
        }}
      />
      {state && <TitleChip pane={pane} state={state} onPrompt={onPrompt} />}
      {state && <SaveChip pane={pane} state={state} onPrompt={onPrompt} />}
    </form>
  );
}

const PointerIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M3 1v12l3.2-2.9 2 4.6 2-.9-2-4.5H12.5z" fill="currentColor" />
  </svg>
);

const PadIcon = () => (
  <svg viewBox="0 0 20 14" width="20" height="14" aria-hidden="true">
    <path
      fillRule="evenodd"
      fill="currentColor"
      d="M5.5 1h9C18 1 20 7.5 20 10.5c0 3-3 3.5-4.5 1L14 9.5H6l-1.5 2C3 14 0 13.5 0 10.5 0 7.5 2 1 5.5 1zM5 3.5v1.25H3.75v1.5H5V7.5h1.5V6.25h1.25v-1.5H6.5V3.5zM14 3.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM12.5 5.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"
    />
  </svg>
);

/** Every controller and the pane it plays in. */
function ControllersPanel({ state, onClose }: { state: ToolbarState; onClose: () => void }) {
  useEscape(onClose);
  return (
    <section className="panel" role="dialog" aria-label="Controllers">
      {state.pads.length === 0 && <span className="hint">{padsHint(state)}</span>}
      {state.pads.map((pad) => (
        <PadChip key={pad.id} pad={pad} split={state.split} />
      ))}
      <button type="button" autoFocus onClick={onClose}>
        Done
      </button>
    </section>
  );
}

/** The controllers that play in a pane, one mark each. It opens the list of them all. */
function PadsButton({ pane, state, open, onOpen }: { pane: PaneName; state: ToolbarState; open: boolean; onOpen: () => void }) {
  const pads = state.pads.filter((pad) => pad.route === pane || pad.route === 'all');
  const names = pads.map((pad) => pad.name).join(', ') || 'none';
  return (
    <button
      type="button"
      className={`pads${pads.length === 0 ? ' none' : ''}`}
      aria-label={`${paneText(state.split, pane)} controllers: ${names}`}
      title={`Controllers here: ${names}. Choose where each one plays`}
      aria-expanded={open}
      onClick={onOpen}
    >
      {pads.length > 3 ? (
        <>
          <PadIcon /> {pads.length}
        </>
      ) : (
        pads.map((pad) => <span key={pad.id}>{pad.pointer ? <PointerIcon /> : <PadIcon />}</span>)
      )}
      {pads.length === 0 && <PadIcon />}
      {state.pads.length === 0 && <span className="wide">{padsHint(state)}</span>}
    </button>
  );
}

function PadChip({ pad, split }: { pad: PadSummary; split: SplitName }) {
  return (
    <div className="pad" role="group" aria-label={pad.name}>
      <span className="pad-name" title={pad.name}>
        {pad.name}
      </span>
      <span className="segments">
        {routes(split).map(({ route, label, title, is }) => (
          <button
            key={route}
            type="button"
            title={title}
            aria-pressed={is.includes(pad.route)}
            className={is.includes(pad.route) ? 'on' : undefined}
            // Pressing the one it shows as keeps the route it has.
            onClick={() => is.includes(pad.route) || setRoute(pad.id, route)}
          >
            {label}
          </button>
        ))}
      </span>
      <button
        type="button"
        className={`mouse${pad.pointer ? ' on' : ''}`}
        aria-label="Use as a mouse"
        aria-pressed={pad.pointer}
        title={
          pad.pointer
            ? 'Always a mouse: left stick moves, A clicks, right stick scrolls. Click here, or both sticks at once, to play with it again.'
            : 'Always use as a mouse, as clicking both sticks at once does. Or hold the left trigger to be a mouse for a moment.'
        }
        onClick={() => setPointer(pad.id, !pad.pointer)}
      >
        <PointerIcon />
      </button>
    </div>
  );
}

/** What a pane's bar has open. */
type Opened = 'player' | 'pads' | Prompt;

/** The question a prompt asks, unless the pane has left the page it is about. */
function Question({ prompt, state, onClose }: { prompt: Prompt; state: ToolbarState; onClose: () => void }) {
  const asked = state[prompt.pane];
  const stands = {
    allow: asked.offered,
    stop: asked.app !== null,
    'title-allow': asked.request === prompt.title,
    'title-limit': asked.playing?.name === prompt.title,
  }[prompt.kind];
  useEffect(() => {
    if (!stands) onClose();
  }, [stands, onClose]);
  if (!stands) return null;
  const Bar = prompt.kind === 'allow' || prompt.kind === 'stop' ? PromptBar : TitlePromptBar;
  return <Bar prompt={prompt} state={asked} toolbar={state} onClose={onClose} />;
}

/**
 * A pane's own bar: whose it is, its address and its controllers. What it
 * opens goes between it and the page, and the page gets shorter for it.
 */
function PaneBar({ pane, state, opened, onOpen }: { pane: PaneName; state: ToolbarState; opened: Opened | null; onOpen: (opened: Opened | null) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const isOpen = opened !== null;
  // The app lays the page out beside the bar, so it is told how tall the bar is.
  useLayoutEffect(() => {
    if (!isOpen || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => bar.current && void growBar(pane, bar.current.offsetHeight));
    observer.observe(bar.current!);
    return () => {
      observer.disconnect();
      void growBar(null, 0);
    };
  }, [pane, isOpen]);
  const close = useCallback(() => onOpen(null), [onOpen]);
  const toggle = (what: 'player' | 'pads') => onOpen(opened === what ? null : what);
  const profile = paneProfile(state, pane);
  return (
    <div ref={bar} className={`bar${isOpen ? ' open' : ''}`} style={{ borderColor: profile?.color }}>
      <div className="bar-row">
        {state[pane].profile === null ? (
          <span className="address">{numbered(state.split) && <strong className="number">{paneLetter(state.split, pane)}</strong>}</span>
        ) : (
          <AddressBar
            pane={pane}
            split={state.split}
            state={state[pane]}
            profile={profile}
            shared={sharesProfile(state, pane)}
            onPrompt={onOpen}
            onProfiles={() => toggle('player')}
          />
        )}
        <PadsButton pane={pane} state={state} open={opened === 'pads'} onOpen={() => toggle('pads')} />
      </div>
      {opened === 'player' && <PlayerPanel pane={pane} state={state} onClose={close} />}
      {opened === 'pads' && <ControllersPanel state={state} onClose={close} />}
      {opened !== null && typeof opened === 'object' && <Question prompt={opened} state={state} onClose={close} />}
    </div>
  );
}

/** Fills the window: the title bar, and each pane's bar on the pane's own edge. The panes' webviews lie over the rest. */
export function Toolbar({ platform = thisPlatform() }: { platform?: Platform }) {
  const [state, setState] = useState<ToolbarState | null>(null);
  useEffect(() => {
    let live = true;
    const unlisten = onState((s) => live && setState(s));
    getState().then((s) => live && setState(s));
    return () => {
      live = false;
      unlisten.then((f) => f());
    };
  }, []);
  /** One bar at a time has something open. */
  const [open, setOpen] = useState<{ pane: PaneName; what: Opened } | null>(null);
  // A pane the split closes closes what its bar had open, so it isn't open again when the pane returns.
  const closed = open !== null && state !== null && !openPanes(state.split).includes(open.pane);
  useEffect(() => {
    if (closed) setOpen(null);
  }, [closed]);
  const [reporting, setReporting] = useState(false);
  const doneReporting = useCallback(() => setReporting(false), []);
  const problems = state?.problems ?? [];
  return (
    <div className="app">
      <Titlebar state={state} platform={platform}>
        {state && state.saving && !state.family.joined && state.family.step === 'none' && (
          <button type="button" className="update" title="Profiles for each of you, on every computer. An adult sets it up with their phone." onClick={() => void startJoining().catch(() => {})}>
            Set up family
          </button>
        )}
        {state && problems.length > 0 && (
          <button type="button" className="notice" title={noticeTitle(problems, state.split)} onClick={() => setReporting(true)}>
            ⚠ Show a grown-up
          </button>
        )}
      </Titlebar>
      {state && reporting && problems.length > 0 && <ReportBar problems={problems} split={state.split} onClose={doneReporting} />}
      {state && state.family.step !== 'none' && (
        <div className="cover">
          <Joining family={state.family} />
        </div>
      )}
      <div className="parts" hidden={state !== null && state.family.step !== 'none'}>
        {state &&
          splitOf(state.split).panes.map((box, i) => {
            const pane = openPanes(state.split)[i];
            const [x, y, w, h] = box.map((fraction) => `${fraction * 100}%`);
            return (
              <Part key={pane} pane={pane} state={state} opened={open?.pane === pane ? open.what : null} setOpen={setOpen} atBottom={barAtBottom(box)} style={{ left: x, top: y, width: w, height: h }} />
            );
          })}
      </div>
    </div>
  );
}

interface PartProps {
  pane: PaneName;
  state: ToolbarState;
  opened: Opened | null;
  setOpen: (open: { pane: PaneName; what: Opened } | null) => void;
  atBottom: boolean;
  style: CSSProperties;
}

/** A pane's part of the window: its bar, and the room its webview covers. */
function Part({ pane, state, opened, setOpen, atBottom, style }: PartProps) {
  const onOpen = useCallback((what: Opened | null) => setOpen(what && { pane, what }), [pane, setOpen]);
  const nobody = state[pane].profile === null;
  useEffect(() => {
    if (nobody && opened === 'player') onOpen(null);
  }, [nobody, opened, onOpen]);
  return (
    <section className={`part${atBottom ? ' at-bottom' : ''}`} aria-label={paneTitle(state.split, pane)} style={style}>
      <PaneBar pane={pane} state={state} opened={opened} onOpen={onOpen} />
      {nobody ? (
        <div className="home">
          <Empty key={pane} pane={pane} state={state} />
        </div>
      ) : (
        <div className="page" />
      )}
    </section>
  );
}
