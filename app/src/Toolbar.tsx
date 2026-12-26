import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { displayAddress } from './address';
import { chipTitle, nicknameEdit, paneProfile, panesOn, sharesProfile } from './profiles';
import { ISSUES, TEMPORARY_TITLE, copyText, noticeTitle, padsHint } from './report';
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
  type Category,
  type CategoryChoice,
  type PadSummary,
  type PaneName,
  type PaneState,
  type Problem,
  type ProfileSummary,
  type Route,
  type ToolbarState,
} from './api';

const ROUTES: { route: Route; label: string; title: string }[] = [
  { route: 'left', label: 'L', title: 'Left pane' },
  { route: 'both', label: 'Both', title: 'Both panes' },
  { route: 'right', label: 'R', title: 'Right pane' },
  { route: 'off', label: 'Off', title: 'No pane' },
];

/** Whose pane this is: the profile's avatar ringed in its color, with its nickname. It opens the profile bar. */
function ProfileChip({ pane, profile, shared, temporary, onOpen }: { pane: PaneName; profile: ProfileSummary; shared: boolean; temporary: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={`profile${shared ? ' shared' : ''}${temporary ? ' temporary' : ''}`}
      style={{ color: profile.color }}
      aria-label={`${pane} pane player: ${profile.nickname}${temporary ? ', temporary' : ''}`}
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
 * current one's nickname, avatar and color to change. In place of the toolbar,
 * which cannot draw over the panes.
 */
function ProfileBar({ pane, state, onClose }: { pane: PaneName; state: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const current = paneProfile(state, pane);
  const run = (action: Promise<void>) => {
    setBusy(true);
    setError(null);
    void action.catch((e: unknown) => setError(String(e))).finally(() => setBusy(false));
  };
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The native event: it fires once the picker closes, React's on every drag.
    const input = picker.current;
    if (!input) return;
    const commit = () => run(setProfile(pane, { color: input.value }));
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [pane, current?.id]);
  return (
    <header className="toolbar profiles" role="dialog" aria-label={`${pane} pane player`}>
      <strong className="profiles-pane">{pane === 'left' ? '◧ Left pane' : '◨ Right pane'}</strong>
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
              <span key={on} className="on-pane" title={`In the ${on} pane`}>
                {on === 'left' ? 'L' : 'R'}
              </span>
            ))}
          </button>
        ))}
        <button type="button" className="player add" disabled={busy} title="A new player, with sign-ins and saves of their own, in this pane" onClick={() => run(addProfile(pane))}>
          ＋ Add a player
        </button>
      </div>
      {error ? (
        <span className="prompt-error" title={error}>
          {error}
        </span>
      ) : (
        current && (
          <span className="profile-edit" key={current.id}>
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
    </header>
  );
}

/** Which question the toolbar is asking, about which pane's page. */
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
      <button type="button" className="save warn" title={`This page asks to play “${state.request}”`} onClick={() => onPrompt({ pane, kind: 'title-allow', title: state.request! })}>
        ⚠ Wants “{state.request}”
      </button>
    );
  }
  const { playing } = state;
  if (playing === null) return null;
  const left = playing.remainingMs === null ? 'no limit' : `${Math.ceil(playing.remainingMs / 60_000)} min left`;
  return (
    <button type="button" className="save" title={`“${playing.name}”, ${choiceText(playing.category)}: ${left} today`} onClick={() => onPrompt({ pane, kind: 'title-limit', title: playing.name })}>
      <CategoryMark choice={playing.category} /> ⏱ {left}
    </button>
  );
}

/** A parent allows a title in a category, with a daily limit of its own or none, or changes or ends one being played. */
function TitlePromptBar({ prompt, state, toolbar, onClose }: { prompt: Prompt; state: PaneState; toolbar: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<Category | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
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
      <header className="toolbar prompt" role="alertdialog" aria-label={headline}>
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
      </header>
    );
  }
  const current = playing.category.own ?? playing.category.inherited;
  const headline = `“${prompt.title}”: ${choiceText(playing.category)}`;
  const detail =
    error ?? 'Limits are for each player, each day; the lesser one counts. Changes are for a parent. Stopping asks the player to stop and forgets today’s time.';
  return (
    <header className="toolbar prompt" role="alertdialog" aria-label={headline}>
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
    </header>
  );
}

/** Whether this pane's page saves to Bounce House: a warning while it has asked and nobody agreed. */
function SaveChip({ pane, state, onPrompt }: { pane: PaneName; state: PaneState; onPrompt: (prompt: Prompt) => void }) {
  const { app } = state;
  if (app !== null) {
    return (
      <button type="button" className="save" title={`“${app}” saves progress in Bounce House`} onClick={() => onPrompt({ pane, kind: 'stop', title: app })}>
        {state.category && <CategoryMark choice={state.category} />} 💾 Saving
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
    <button type="button" className="save warn" title="This page has asked to save progress in Bounce House" onClick={ask}>
      ⚠ Not saving
    </button>
  );
}

/** The question, in place of the toolbar: it cannot draw over the panes. */
function PromptBar({ prompt, state, toolbar, onClose }: { prompt: Prompt; state: PaneState; toolbar: ToolbarState; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<Category | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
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
    <header className="toolbar prompt" role="alertdialog" aria-label={headline}>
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
    </header>
  );
}

/** One problem, for a parent: what isn't working, what still does, and what to do. */
function ProblemReport({ problem }: { problem: Problem }) {
  const details = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const search = (event: MouseEvent) => {
    event.preventDefault();
    void openIssueSearch(problem.code);
  };
  return (
    <article className="problem">
      <p>
        <strong>{problem.title}</strong> {problem.body}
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

/** What isn't working, in place of the toolbar, which grows taller to fit it while it shows. */
function ReportBar({ problems, onClose }: { problems: Problem[]; onClose: () => void }) {
  useEffect(() => {
    void showReport(true);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      void showReport(false);
    };
  }, [onClose]);
  return (
    <header className="toolbar report" role="dialog" aria-label="What isn’t working">
      <div className="problems">
        {problems.map((problem) => (
          <ProblemReport key={`${problem.code} ${problem.pane ?? ''}`} problem={problem} />
        ))}
      </div>
      <button type="button" autoFocus onClick={onClose}>
        Done
      </button>
    </header>
  );
}

interface AddressBarProps {
  pane: PaneName;
  state: PaneState | null;
  profile: ProfileSummary | null;
  /** Whether the other pane is on this profile too. */
  shared: boolean;
  onPrompt: (prompt: Prompt) => void;
  onProfiles: (pane: PaneName) => void;
}

function AddressBar({ pane, state, profile, shared, onPrompt, onProfiles }: AddressBarProps) {
  const url = state?.url ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = draft ?? displayAddress(url);
  return (
    <form
      className={`address${error ? ' address-error' : ''}`}
      style={{ borderBottomColor: profile?.color }}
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
      {profile && <ProfileChip pane={pane} profile={profile} shared={shared} temporary={state?.temporary ?? false} onOpen={() => onProfiles(pane)} />}
      <button type="button" className="icon" title="Back" onClick={() => paneHistory(pane, 'back')}>
        ‹
      </button>
      <button type="button" className="icon" title="Reload" onClick={() => paneHistory(pane, 'reload')}>
        ↻
      </button>
      <input
        aria-label={`${pane} pane address`}
        placeholder={pane === 'left' ? 'Left pane: type an address' : 'Right pane: type an address'}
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

function PadChip({ pad }: { pad: PadSummary }) {
  return (
    <div className="pad" role="group" aria-label={pad.name}>
      <span className="pad-name" title={pad.name}>
        {pad.name}
      </span>
      <span className="segments">
        {ROUTES.map(({ route, label, title }) => (
          <button
            key={route}
            type="button"
            title={title}
            aria-pressed={pad.route === route}
            className={pad.route === route ? 'on' : undefined}
            onClick={() => setRoute(pad.id, route)}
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
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M3 1v12l3.2-2.9 2 4.6 2-.9-2-4.5H12.5z" fill="currentColor" />
        </svg>
      </button>
    </div>
  );
}

export function Toolbar() {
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
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const close = useCallback(() => setPrompt(null), []);
  const [picking, setPicking] = useState<PaneName | null>(null);
  const donePicking = useCallback(() => setPicking(null), []);
  const [reporting, setReporting] = useState(false);
  const doneReporting = useCallback(() => setReporting(false), []);
  // A question about a page the pane has since left is no longer a question.
  const asked = prompt && state ? state[prompt.pane] : null;
  if (prompt && asked) {
    if (prompt.kind === 'title-allow' ? asked.request === prompt.title : prompt.kind === 'title-limit' ? asked.playing?.name === prompt.title : false) {
      return <TitlePromptBar prompt={prompt} state={asked} toolbar={state!} onClose={close} />;
    }
    if (prompt.kind === 'allow' ? asked.offered : prompt.kind === 'stop' && asked.app !== null) {
      return <PromptBar prompt={prompt} state={asked} toolbar={state!} onClose={close} />;
    }
  }
  if (reporting && state && state.problems.length > 0) return <ReportBar problems={state.problems} onClose={doneReporting} />;
  if (picking && state) return <ProfileBar pane={picking} state={state} onClose={donePicking} />;
  const bar = (pane: PaneName) => (
    <AddressBar
      pane={pane}
      state={state?.[pane] ?? null}
      profile={state && paneProfile(state, pane)}
      shared={state !== null && sharesProfile(state)}
      onPrompt={setPrompt}
      onProfiles={setPicking}
    />
  );
  return (
    <header className="toolbar">
      {bar('left')}
      <div className="pads" aria-label="Controllers">
        {state && state.problems.length > 0 && (
          <button type="button" className="notice" title={noticeTitle(state.problems)} onClick={() => setReporting(true)}>
            ⚠ Show a grown-up
          </button>
        )}
        {state && state.pads.length === 0 && <span className="hint">{padsHint(state)}</span>}
        {state?.pads.map((pad) => <PadChip key={pad.id} pad={pad} />)}
      </div>
      {bar('right')}
    </header>
  );
}
