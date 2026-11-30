/** Router: #/ = list of calendars, #/kalendar/<id> = editor. */
import './style.css';
import { showEditor } from './editor.ts';
import { showHome } from './home.ts';

const root = document.getElementById('app')!;
let teardown: (() => void) | null = null;
let current = 0; // increases with every navigation; a slower, older one must not show its page

async function route() {
  const me = ++current;
  const stale = () => me !== current;
  teardown?.();
  teardown = null;
  window.scrollTo(0, 0);
  const m = location.hash.match(/^#\/kalendar\/(.+)$/);
  document.body.classList.toggle('in-editor', !!m);
  if (m) {
    const t = await showEditor(root, decodeURIComponent(m[1]), stale);
    if (stale()) t();
    else teardown = t;
  } else {
    await showHome(root, stale);
  }
}

window.addEventListener('hashchange', route);
route();
