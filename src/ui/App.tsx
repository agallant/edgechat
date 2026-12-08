import { useEffect } from 'preact/hooks';
import { loadConversations } from '../chat/session';
import { initCaps, loadModel } from '../llm/engine';
import { downloaded, refreshLibrary } from '../llm/library';
import { settings } from '../settings';
import { ChatView } from './ChatView';
import { ModelsView } from './ModelsView';
import { view } from './nav';
import { SettingsView } from './SettingsView';
import { Sidebar } from './Sidebar';
import { UpdatePrompt } from './UpdatePrompt';

async function start(): Promise<void> {
  await Promise.all([loadConversations(), initCaps(), refreshLibrary()]);
  // Bring back the last model automatically, but only if it's already on the device.
  const last = settings.value.lastModelId;
  if (last && downloaded.value.has(last)) {
    loadModel(last, settings.value.preferCpu).catch(() => undefined);
  }
}

export function App() {
  useEffect(() => {
    void start();
  }, []);

  const v = view.value;
  return (
    <div class="app">
      <Sidebar />
      <main class="main">{v === 'models' ? <ModelsView /> : v === 'settings' ? <SettingsView /> : <ChatView />}</main>
      <UpdatePrompt />
    </div>
  );
}
