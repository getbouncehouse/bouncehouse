// Stands in for the panes' webviews, which the app lays over the toolbar's page.

/* Where the app lays each pane's page. */
export const pagesCss = `
.page { display: grid; place-items: center; background: var(--field); box-shadow: inset 0 0 0 1px var(--line); color: var(--muted); }
.page::after { content: 'Page'; }
`;
