// The page a pane shows in place of a site that kid safe blocked.

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The site a blocked page is about, or null when it names none a pane could open. */
export function blockedSite(search: string): URL | null {
  try {
    const site = new URL(new URLSearchParams(search).get('to') ?? '');
    return /^https?:$/.test(site.protocol) ? site : null;
  } catch {
    return null;
  }
}

/** Kid safe's reasons, by the names crates/bounce-kidsafe gives them. */
const WHY: Record<string, (site: string) => [title: string, body: string]> = {
  search: (site) => [`${site} is blocked`, 'This search engine has no safe search that stays on. Google, Bing and DuckDuckGo work.'],
  proxy: (site) => [`${site} is blocked`, 'It can open any other site, even blocked ones.'],
  filter: (site) => [`${site} is blocked`, 'It’s on a list of sites that aren’t for kids or aren’t safe.'],
  unchecked: (site) => [`Couldn’t check ${site}`, 'Each site is checked before it opens, and the check isn’t answering. This computer may be offline, or its network may block the check.'],
};

export function blockedHtml(search: string): string {
  const site = blockedSite(search);
  const why = new URLSearchParams(search).get('why') ?? '';
  const words = Object.hasOwn(WHY, why) ? WHY[why] : WHY.filter;
  const [title, body] = words(site?.hostname.replace(/^www\./, '') ?? 'This site');
  const again = why === 'unchecked' && site ? `<a href="${escape(site.href)}">Try again</a>` : '';
  return `<h1>${escape(title)}</h1><p>${escape(body)}</p><p class="actions">${again}<button type="button">Go back</button></p>`;
}
