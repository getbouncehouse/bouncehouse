import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { closeScreens, getState, setSplit } from './api';
import { ScreensPanel } from './Screens';
import './toolbar.css';
import './screens.css';

const close = (refocus: boolean) => void closeScreens(refocus);

void getState().then(({ split }) =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ScreensPanel split={split} onPick={(picked) => void setSplit(picked)} onClose={close} />
    </StrictMode>,
  ),
);
