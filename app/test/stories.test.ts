// @vitest-environment jsdom
// Every story renders, and its play function passes, so a story cannot rot
// unnoticed: the stories are the checklist of the app's notable screens.
import { composeStories, setProjectAnnotations } from '@storybook/react-vite';
import { afterEach, describe, it } from 'vitest';
import preview from '../.storybook/preview';
import * as blocked from '../stories/Blocked.stories';
import * as controllerCheck from '../stories/ControllerCheck.stories';
import * as cover from '../stories/Cover.stories';
import * as emails from '../stories/Emails.stories';
import * as family from '../stories/Family.stories';
import * as phone from '../stories/Phone.stories';
import * as retro from '../stories/Retro.stories';
import * as screens from '../stories/Screens.stories';
import * as toolbar from '../stories/Toolbar.stories';

setProjectAnnotations(preview);
// React's act() is used by the renderer in a test environment.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
});

function runAll(file: string, stories: Parameters<typeof composeStories>[0]) {
  describe(file, () => {
    for (const [name, Story] of Object.entries(composeStories(stories)) as [string, { run: () => Promise<void> }][]) {
      it(name, async () => {
        await Story.run();
      });
    }
  });
}

runAll('Toolbar', toolbar);
runAll('Screens', screens);
runAll('Retro player', retro);
runAll('Controller check', controllerCheck);
runAll('Blocked', blocked);
runAll('Time is up', cover);
runAll('Emails', emails);
runAll('Family', family);
runAll('Adult’s phone', phone);
