import { createRoot } from 'react-dom/client';
import favicon from './brand/favicon.svg';
import { App } from './App.tsx';
import './index.css';

const icon = document.createElement('link');
icon.rel = 'icon';
icon.href = favicon;
document.head.append(icon);

createRoot(document.getElementById('root')!).render(<App />);
