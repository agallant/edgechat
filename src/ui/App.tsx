import { useEffect } from 'preact/hooks';
import { loadConversations } from '../chat/session';
import { loadNotes } from '../notes/notes';
import { findModel } from '../llm/catalog';
import { engine, initCaps, loadModel, modelRequests, planForDevice } from '../llm/engine';
import { downloaded, refreshLibrary } from '../llm/library';
import { settings } from '../settings';
import { tidyCollections } from '../zim/collections';
import { ArticleView } from './ArticleView';
import { ArtifactsView } from './ArtifactsView';
import { ChatView } from './ChatView';
import { KnowledgeView } from './KnowledgeView';
import { HelpView } from './HelpView';
import { ModelsView } from './ModelsView';
import { view } from './nav';
import { NotesView } from './NotesView';
import { SettingsView } from './SettingsView';
import { Sidebar } from './Sidebar';
import { UpdatePrompt } from './UpdatePrompt';

async function start(): Promise<void> {
  const picked = modelRequests();
  const [, c] = await Promise.all([loadConversations(), initCaps(), refreshLibrary()]);
  // A failed read shows in `notesError`.
  loadNotes().catch(() => undefined);
  // Drops collections the browser cleared, and leftovers of a copy cut off by closing the page.
  tidyCollections().catch(() => undefined);
  // Bring back the last model automatically, but only if it's fully on the device and the person
  // hasn't already picked one while we were checking.
  const { lastModelId, preferCpu } = settings.value;
  const model = lastModelId ? findModel(lastModelId) : undefined;
  const plan = model ? planForDevice(model, c, preferCpu) : null;
  const ready = model && plan && downloaded.value.get(model.id)?.complete.includes(plan.variant.dtype);
  if (model && ready && modelRequests() === picked && engine.value.kind === 'idle') {
    loadModel(model.id, preferCpu).catch(() => undefined);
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
      <main class="main">
        {v === 'models' ? (
          <ModelsView />
        ) : v === 'notes' ? (
          <NotesView />
        ) : v === 'knowledge' ? (
          <KnowledgeView />
        ) : v === 'article' ? (
          <ArticleView />
        ) : v === 'settings' ? (
          <SettingsView />
        ) : v === 'artifacts' ? (
          <ArtifactsView />
        ) : v === 'help' ? (
          <HelpView />
        ) : (
          <ChatView />
        )}
      </main>
      <UpdatePrompt />
    </div>
  );
}
