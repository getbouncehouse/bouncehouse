import type { PaneName, ProfileSummary, ToolbarState } from './api';
import { openPanes } from './split';

/** The profile a pane is on. */
export function paneProfile(state: ToolbarState, pane: PaneName): ProfileSummary | null {
  return state.profiles.find((profile) => profile.id === state[pane].profile) ?? null;
}

/** The panes a profile is open in. */
export function panesOn(state: ToolbarState, profile: number): PaneName[] {
  return openPanes(state.split).filter((pane) => state[pane].profile === profile);
}

/** Whether another open pane is on this one's profile, and so shares its sign-ins and saves. */
export function sharesProfile(state: ToolbarState, pane: PaneName): boolean {
  const { profile } = state[pane];
  return profile !== null && panesOn(state, profile).length > 1;
}

/** What a pane's profile chip says when pointed at. */
export function chipTitle(profile: ProfileSummary, shared: boolean): string {
  return shared
    ? `${profile.nickname}, in more than one pane: they share sign-ins and saves. Change or add a player`
    : `${profile.nickname}. Change or add a player`;
}

/** What a nickname field's text would be saved as, or null to leave the nickname alone. */
export function nicknameEdit(draft: string, current: string): string | null {
  const nickname = draft.trim();
  return nickname === '' || nickname === current ? null : nickname;
}
