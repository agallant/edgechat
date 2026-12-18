import { HELP, isOff, pickedText, type HelpCommand } from '../onebox/help';
import { settings } from '../settings';
import { compose, go } from './nav';
import { Page } from './Page';

/**
 * What EdgeChat answers by itself, before or without the model: a few examples per kind of
 * question, each of which opens the chat with it in the message box, and the "/" shortcut for it.
 */
export function HelpView() {
  const tools = settings.value.tools;
  const off = (c: HelpCommand) => isOff(c, tools);
  return (
    <Page title="What can I ask?">
      <p class="hint">
        Ask a model anything once one is loaded. Some questions EdgeChat answers by itself, exactly and instantly, even
        with no model: tap an example to try it. In the message box, type <kbd>/</kbd> to pick from these, or a shortcut
        such as <code>/weather Lisbon</code>.
      </p>
      {HELP.map((section, i) => (
        <details class="panel help-section" key={section.title} open={i === 0}>
          <summary>
            <h2>{section.title}</h2>
            <span class="hint">{section.note}</span>
          </summary>
          <dl class="help-list">
            {section.commands.map((c) => (
              <div key={c.command} class="help-item">
                <dt>
                  {c.title} <code class="help-cmd">{c.arg ? `/${c.command} ${c.arg}` : `/${c.command}`}</code>
                  {off(c) && <span class="help-off">Off in Settings</span>}
                </dt>
                <dd>
                  {c.examples.map((e) => (
                    <button key={e} type="button" class="suggestion" onClick={() => compose(e)}>
                      {e}
                    </button>
                  ))}
                  {c.insert && (
                    <button
                      type="button"
                      class="suggestion ghost"
                      aria-label={`Start a ${c.title.toLowerCase()} question`}
                      onClick={() => {
                        const p = pickedText(c);
                        compose(p.text, p.start, p.end);
                      }}
                    >
                      {c.insert.replace('{}', '…')}
                      {c.insert.includes('{}') ? '' : '…'}
                    </button>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ))}
      <section class="panel" aria-labelledby="help-more">
        <h2 id="help-more">Everything else</h2>
        <p class="hint">
          Anything else goes to the model you’ve loaded, which runs on this device. Your notes and offline collections
          are searched when a question matches them. Turn any of these answers off in{' '}
          <button type="button" class="link-btn inline" onClick={() => go('settings')}>
            Settings → Smart answers
          </button>
          .
        </p>
      </section>
    </Page>
  );
}
