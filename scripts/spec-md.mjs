/**
 * The spec-markdown kit the lints share: one word count, one fence blanker,
 * one list of source extensions, one anchor slug, one section splitter.
 */

/** Extensions of the files specs point at and code comments cite specs from. */
export const SOURCE_EXTENSIONS = [
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'rs', 'json', 'css', 'html', 'md',
  'sh', 'ps1', 'yaml', 'yml', 'toml',
];

/**
 * The word count behind the spec budgets: whitespace tokens, minus table
 * plumbing. A separator row and the `|` cell delimiters are markup, not prose,
 * so a rule list rendered as a table — the house form — costs the same words
 * as the bullets it replaced. Applied to source text too (the prose audit
 * measures comment density with it), where a divider line is not prose either.
 */
export function countWords(text) {
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.includes('---') && /^[|\s:-]+$/.test(line)) continue;
    count += line.match(/[^\s|]+/g)?.length ?? 0;
  }
  return count;
}

/** The lines of a markdown text with fenced code blocks blanked, for prose-only checks. */
export function proseLines(text) {
  let inFence = false;
  return text.split('\n').map((line) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return ''; }
    return inFence ? '' : line;
  });
}

/** GitHub-style anchor slug for a heading title. */
export function githubSlug(title) {
  let t = title.trim().replace(/`/g, '');
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'); // unwrap md links
  return t
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s/g, '-');
}

/**
 * A markdown text cut at its headings of exactly `level` (`#` count), fenced
 * code aside: the text before the first one, then each heading with its body.
 */
export function sections(text, level) {
  const lines = text.split('\n');
  const prose = proseLines(text);
  const marker = new RegExp(`^${'#'.repeat(level)} (.+)$`);
  const out = [{ heading: null, lines: [] }];
  lines.forEach((line, i) => {
    const m = prose[i].match(marker);
    if (m) out.push({ heading: m[1].trim(), lines: [] });
    out.at(-1).lines.push(line);
  });
  return out.map(({ heading, lines: l }) => ({ heading, text: l.join('\n') }));
}
