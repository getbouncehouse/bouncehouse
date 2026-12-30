// A flow drawn as numbered steps: what each screen shows at that moment, what
// is sent, and which rows change. docs/specs/family-data.md has the rules.
import type { ReactNode } from 'react';
import signInCss from '../../../server/src/index.css?inline';
import screensCss from '../../src/screens.css?inline';
import familyCss from '../../src/family/family.css?inline';
import toolbarCss from '../../src/toolbar.css?inline';
import flowsCss from './flows.css?inline';

/**
 * A page's stylesheet, applied to one kind of screen in a page that shows
 * several: what it says of the page, it says of the screen. A build minifies
 * the sheet, so no spacing can be relied on.
 */
function onScreen(selector: string, css: string) {
  const nested = css.replace(/(^|[{};/\s])(?:html\s*,\s*body\s*,\s*#root|:root|body)\s*\{/g, '$1& {');
  const missed = nested.match(/(?:^|[{};,/\s])(?::root|html|body)(?![\w-])[^{};]*\{/);
  if (missed) throw new Error(`A rule for the page that ${selector} would lose: ${missed[0]}`);
  return `${selector} {\n${nested}\n}\n`;
}

export const sequenceCss = onScreen('.computer-screen', toolbarCss + screensCss + familyCss) + onScreen('.phone-screen', signInCss) + flowsCss;

export type Party = 'Computer' | 'Laptop' | 'Phone' | 'Server';

export interface Step {
  title: string;
  /** What the person does, or why this step is as it is. */
  text: ReactNode;
  screens: ReactNode;
  /** What is sent, in order. */
  sent?: [from: Party, to: Party, what: string][];
  /** The rows that change, and where. */
  stored?: [where: 'Postgres' | 'Family' | 'Computer' | 'Laptop', what: string][];
}

function Notes({ step }: { step: Step }) {
  return (
    <>
      {step.sent && (
        <ol className="sent" aria-label="Sent">
          {step.sent.map(([from, to, what], i) => (
            <li key={i}>
              <b>{from} → {to}</b> {what}
            </li>
          ))}
        </ol>
      )}
      {step.stored && (
        <dl className="stored" aria-label="Stored">
          {step.stored.map(([where, what], i) => (
            <div key={i}>
              <dt>{where}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

/** `numbered`: the steps follow each other. Otherwise each is a case of its own. */
export function Sequence({ title, intro, steps, numbered = true }: { title: string; intro: string; steps: Step[]; numbered?: boolean }) {
  const List = numbered ? 'ol' : 'ul';
  return (
    <article className="sequence">
      <header>
        <h1>{title}</h1>
        <p>{intro}</p>
      </header>
      <List className="steps">
        {steps.map((step, i) => (
          <li key={step.title} className="step" aria-label={step.title}>
            <div className="says">
              <h2>
                {numbered && <span className="step-number">{i + 1}</span>}
                {step.title}
              </h2>
              <p>{step.text}</p>
              <Notes step={step} />
            </div>
            <div className="screens">{step.screens}</div>
          </li>
        ))}
      </List>
    </article>
  );
}
