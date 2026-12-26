// Storybook for every notable screen: the toolbar against a stand-in backend,
// the retro player's shelf and stage, the controller check, and every email the
// sign-in server sends.
import type { StorybookConfig } from '@storybook/react-vite';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));

const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.tsx'],
  addons: ['selfie.dev'],
  // The pictures the emails load from bouncehou.se.
  staticDirs: [{ from: '../../server/public/email', to: '/email' }],
  framework: '@storybook/react-vite',
  core: { disableTelemetry: true },
  viteFinal: (vite) => {
    // The app's own pages are its build inputs, never Storybook's.
    if (vite.build?.rollupOptions) delete vite.build.rollupOptions.input;
    // The retro player's files are outside this package.
    vite.server = { ...vite.server, port: undefined, strictPort: false, fs: { ...vite.server?.fs, allow: [repo] } };
    return vite;
  },
};

export default config;
