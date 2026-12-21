import type { PaneName, ProfileSummary, ToolbarState } from './api';

export const PANES: PaneName[] = ['left', 'right'];

/** The profile a pane is on. */
export function paneProfile(state: ToolbarState, pane: PaneName): ProfileSummary | null {
  return state.profiles.find((profile) => profile.id === state[pane].profile) ?? null;
}

/** The panes a profile is open in. */
export function panesOn(state: ToolbarState, profile: string): PaneName[] {
  return PANES.filter((pane) => state[pane].profile === profile);
}

/** Whether both panes are on one profile, and so share its sign-ins and saves. */
export function sharesProfile(state: ToolbarState): boolean {
  return state.left.profile === state.right.profile;
}

/** What a pane's profile chip says when pointed at. */
export function chipTitle(profile: ProfileSummary, shared: boolean): string {
  return shared
    ? `${profile.nickname}, in both panes: they share sign-ins and saves. Change or add a player`
    : `${profile.nickname}. Change or add a player`;
}

/** What a nickname field's text would be saved as, or null to leave the nickname alone. */
export function nicknameEdit(draft: string, current: string): string | null {
  const nickname = draft.trim();
  return nickname === '' || nickname === current ? null : nickname;
}
