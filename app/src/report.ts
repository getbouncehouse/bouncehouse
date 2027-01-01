import type { Problem, SplitName, ToolbarState } from './api';
import { thePane, upper } from './split';

/** Where a parent searches for a problem's code, as the report writes it. */
export const ISSUES = 'github.com/playbouncehouse/bouncehouse/issues';

/** What the toolbar's middle says when no pad is listed. */
export function padsHint(state: ToolbarState): string | null {
  if (state.problems.some((problem) => problem.code === 'BH-PADS')) return 'Controllers are off';
  return state.pads.length === 0 ? 'Connect a controller' : null;
}

/** A problem's few words, which the app starts with "The left pane", naming its pane by where it is now. */
export function problemTitle(problem: Problem, split: SplitName): string {
  if (!problem.pane) return problem.title;
  return problem.title.replace(`The ${problem.pane} pane`, upper(thePane(split, problem.pane)));
}

/** What the toolbar's notice says when pointed at: every problem's few words. */
export function noticeTitle(problems: Problem[], split: SplitName): string {
  return `${problems.map((problem) => problemTitle(problem, split)).join(' ')} Show this to a grown-up.`;
}

/** What a pane's player chip says when pointed at, ahead of the rest. */
export const TEMPORARY_TITLE = 'Temporary player: sign-ins and site data in this pane are gone when Bounce House closes.';

/**
 * Copies by `write`, the app's own clipboard write. Where that fails, selects
 * the text in `fallback` and tries the page's copy, so a parent can press
 * Ctrl+C or Cmd+C if that fails too.
 */
export async function copyText(write: () => Promise<unknown>, fallback: HTMLTextAreaElement | null): Promise<boolean> {
  try {
    await write();
    return true;
  } catch {
    if (!fallback) return false;
    fallback.focus();
    fallback.select();
    try {
      return fallback.ownerDocument.execCommand('copy');
    } catch {
      return false;
    }
  }
}
