import type { PaneName, PersonSummary, ToolbarState } from './api';
import { openPanes } from './split';

/** Who is in a pane. */
export function panePerson(state: ToolbarState, pane: PaneName): PersonSummary | null {
  return state.people.find((person) => person.id === state[pane].person) ?? null;
}

/** The panes a person is in. */
export function panesOn(state: ToolbarState, person: number): PaneName[] {
  return openPanes(state.split).filter((pane) => state[pane].person === person);
}

/** Whether this one's person is in another open pane, which shares its sign-ins and saves. */
export function sharesPerson(state: ToolbarState, pane: PaneName): boolean {
  const { person } = state[pane];
  return person !== null && panesOn(state, person).length > 1;
}

/** What a pane's player chip says when pointed at. */
export function chipTitle(person: PersonSummary, shared: boolean): string {
  return shared
    ? `${person.nickname}, in more than one pane: they share sign-ins and saves. Change or add a player`
    : `${person.nickname}. Change or add a player`;
}

/** What a nickname field's text would be saved as, or null to leave the nickname alone. */
export function nicknameEdit(draft: string, current: string): string | null {
  const nickname = draft.trim();
  return nickname === '' || nickname === current ? null : nickname;
}
