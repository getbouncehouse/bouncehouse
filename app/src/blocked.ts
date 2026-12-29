import './blocked.css';
import { blockedHtml } from './blockedview';

const root = document.getElementById('blocked')!;
root.innerHTML = blockedHtml(location.search);
root.querySelector('button')?.addEventListener('click', () => history.back());
