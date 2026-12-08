import { effect, signal } from '@preact/signals';
import { render } from 'preact';
import { settings } from './settings';
import { App } from './ui/App';
import './styles.css';

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const systemIsDark = signal(systemDark.matches);
systemDark.addEventListener('change', (e) => {
  systemIsDark.value = e.matches;
});

// Apply the theme choice; "system" defers to prefers-color-scheme in CSS, and the browser bar
// color follows the OS when it switches between light and dark.
effect(() => {
  const theme = settings.value.theme;
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'system' && systemIsDark.value);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f172a' : '#ffffff');
});

const root = document.getElementById('app');
if (root) render(<App />, root);
