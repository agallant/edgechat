import { effect } from '@preact/signals';
import { render } from 'preact';
import { settings } from './settings';
import { App } from './ui/App';
import './styles.css';

// Apply the theme choice; "system" defers to prefers-color-scheme in CSS.
effect(() => {
  const theme = settings.value.theme;
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f172a' : '#ffffff');
});

const root = document.getElementById('app');
if (root) render(<App />, root);
