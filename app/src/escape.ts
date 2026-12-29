/** Text as HTML that shows it, in an element or a quoted attribute. */
export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
