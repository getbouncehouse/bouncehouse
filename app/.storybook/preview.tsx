import type { Decorator, Preview } from '@storybook/react-vite';
import { useLayoutEffect } from 'react';

/**
 * Each screen's stylesheet sets `:root` and `body`, as in its own page, so a
 * story brings its sheet as `parameters.pageCss` and only it applies.
 */
const withPageCss: Decorator = (Story, { parameters }) => {
  const css: string = parameters.pageCss ?? '';
  useLayoutEffect(() => {
    let style = document.getElementById('page-css');
    if (!style) {
      style = document.createElement('style');
      style.id = 'page-css';
      document.head.append(style);
    }
    style.textContent = css;
  }, [css]);
  return <Story />;
};

const preview: Preview = {
  decorators: [withPageCss],
  parameters: { layout: 'fullscreen' },
};

export default preview;
