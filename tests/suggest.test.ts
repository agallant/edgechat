import { describe, expect, it } from 'vitest';
import {
  availableActions,
  buildRequest,
  checkOutput,
  cleanOutput,
  inCodeBlock,
  joinContinuation,
  lastSentence,
  loops,
  markdownProblem,
  midSentence,
  paramsB,
  sectionLevel,
  tail,
  type WriteContext,
} from '../src/artifacts/suggest';
import { stripComments } from '../src/artifacts/slides';

const ctx = (over: Partial<WriteContext> = {}): WriteContext => ({
  title: 'Trip plan',
  before: '',
  selected: '',
  after: '',
  inline: false,
  ...over,
});

describe('which actions are offered', () => {
  it('parses model sizes', () => {
    expect(paramsB('135M')).toBeCloseTo(0.135);
    expect(paramsB('1.7B')).toBe(1.7);
    expect(paramsB('')).toBe(0);
    expect(paramsB(undefined)).toBe(0);
  });

  it('offers nothing without a model, and hides actions a small model can’t do well', () => {
    const c = ctx({ before: 'Some text.' });
    expect(availableActions(c, 0)).toEqual([]);
    expect(availableActions(c, 0.36)).toEqual([]);
    expect(availableActions(c, 0.6)).toEqual(['continue']);
    const sel = ctx({ before: 'a', selected: 'A selection that is long enough to rewrite.' });
    expect(availableActions(sel, 0.6)).toEqual([]);
    expect(availableActions(sel, 1.7)).toEqual(['rewrite', 'shorten']);
  });

  it('offers an outline only for an empty document with a real title', () => {
    expect(availableActions(ctx(), 1)).toEqual(['outline']);
    expect(availableActions(ctx({ title: 'Untitled document' }), 1)).toEqual([]);
    expect(availableActions(ctx({ after: 'text' }), 1)).toEqual([]);
  });

  it('needs a selection of some length to rewrite', () => {
    expect(availableActions(ctx({ before: 'x', selected: 'short' }), 2)).toEqual([]);
  });
});

describe('reading the cursor position', () => {
  it('knows when the cursor is mid-sentence', () => {
    expect(midSentence('We went to the')).toBe(true);
    expect(midSentence('We went home.')).toBe(false);
    expect(midSentence('We went home.\n\n')).toBe(false);
    expect(midSentence('# Lisbon')).toBe(false);
    expect(midSentence('- sunscreen')).toBe(false);
    expect(midSentence('')).toBe(false);
  });

  it('finds the current section level, ignoring code', () => {
    expect(sectionLevel('# A\n\n## B\n\ntext')).toBe(2);
    expect(sectionLevel('# A\n```\n### not\n```\n')).toBe(1);
    expect(sectionLevel('plain')).toBe(0);
  });

  it('keeps the end of long text, from a line break', () => {
    expect(tail('short', 100)).toBe('short');
    const t = tail(`${'a'.repeat(100)}\n\nlast part`, 40);
    expect(t.endsWith('last part')).toBe(true);
    expect(t.length).toBeLessThanOrEqual(40);
  });
});

describe('prompts', () => {
  it('asks to finish a sentence, or for the next paragraph', () => {
    const mid = buildRequest('continue', ctx({ before: 'We packed the' }), 4000);
    expect(mid.turns[1]?.content).toContain('Finish the unfinished sentence');
    const next = buildRequest('continue', ctx({ before: 'We packed.' }), 4000);
    expect(next.turns[1]?.content).toContain('next paragraph');
    expect(buildRequest('continue', ctx({ before: 'We packed.' }), 4000, true).maxNewTokens).toBeLessThan(next.maxNewTokens);
  });

  it('fits long text into the prompt', () => {
    const r = buildRequest('continue', ctx({ before: 'word '.repeat(5000) }), 2000);
    expect(r.turns[1]?.content.length).toBeLessThan(2000);
  });

  it('sizes a rewrite by the selection', () => {
    const r = buildRequest('rewrite', ctx({ selected: 'x'.repeat(300), inline: true }), 4000);
    expect(r.maxNewTokens).toBe(148);
    expect(r.turns[1]?.content).toContain('single paragraph');
  });
});

describe('cleaning replies', () => {
  const c = ctx({ before: 'We went to Lisbon in May.' });
  it('drops preambles, sign-offs, fences, quotes and reasoning', () => {
    expect(cleanOutput('Sure! Here is the next paragraph:\n\nThe city was warm.', 'continue', c, false)).toBe('The city was warm.');
    expect(cleanOutput('The city was warm.\n\nLet me know if you want more!', 'continue', c, false)).toBe('The city was warm.');
    expect(cleanOutput('```markdown\nThe city was warm.\n```', 'continue', c, false)).toBe('The city was warm.');
    expect(cleanOutput('"The city was warm."', 'rewrite', c, false)).toBe('The city was warm.');
    expect(cleanOutput('<think>hmm</think>The city was warm.', 'continue', c, false)).toBe('The city was warm.');
  });

  it('removes an echo of the text before the cursor', () => {
    expect(cleanOutput('Lisbon in May. The city was warm.', 'continue', c, false)).toBe('The city was warm.');
  });

  it('cuts a reply that ran out of room at its last full sentence', () => {
    expect(cleanOutput('The city was warm. We walked to the', 'continue', c, true)).toBe('The city was warm.');
    expect(lastSentence('No end here')).toBe('');
    expect(lastSentence('He said "go." Then')).toBe('He said "go."');
  });

  it('puts outline headings under the title', () => {
    expect(cleanOutput('# One\n- a\n# Two\n- b', 'outline', ctx(), false)).toBe('## One\n- a\n## Two\n- b');
  });
});

describe('checks', () => {
  it('finds loops and broken Markdown', () => {
    expect(loops('It was fun. It was fun. It was fun.')).toBe(true);
    expect(loops('It was fun. We swam. It was fun.')).toBe(false);
    expect(markdownProblem('```js\nx')).toBe('unclosed code block');
    expect(markdownProblem('see [the site](https://x')).toBe('unclosed link');
    expect(markdownProblem('- [ ] task and [ok](https://x)')).toBeNull();
    expect(markdownProblem('<script>x</script>')).toBe('raw HTML');
  });

  it('checks a continuation', () => {
    const c = ctx({ before: '## Day one\n\nWe arrived.' });
    expect(checkOutput('The hotel was close to the river.', 'continue', c).ok).toBe(true);
    expect(checkOutput('', 'continue', c)).toEqual({ ok: false, reason: 'empty' });
    expect(checkOutput('Ok.', 'continue', c)).toEqual({ ok: false, reason: 'too short' });
    expect(checkOutput('## Day two\n\nWe left early in the day.', 'continue', c)).toEqual({ ok: false, reason: 'adds a heading' });
    expect(checkOutput('<|im_end|> user: more', 'continue', c)).toEqual({ ok: false, reason: 'prompt text in reply' });
  });

  it('checks a rewrite and a shortening', () => {
    const src = 'The meeting, which was held on Tuesday afternoon, went on for much longer than anyone had expected it to.';
    const c = ctx({ selected: src, inline: true });
    expect(checkOutput('Tuesday’s meeting ran much longer than expected.', 'shorten', c).ok).toBe(true);
    expect(checkOutput(src, 'rewrite', c)).toEqual({ ok: false, reason: 'unchanged' });
    expect(checkOutput(`${src} Indeed.`, 'shorten', c)).toEqual({ ok: false, reason: 'not shorter' });
    expect(checkOutput('Ran long.', 'shorten', c)).toEqual({ ok: false, reason: 'too short' });
    expect(checkOutput('Tuesday’s meeting ran long.\n\nVery long, longer than anyone expected.', 'rewrite', c)).toEqual({
      ok: false,
      reason: 'not a single paragraph',
    });
    expect(checkOutput('x'.repeat(src.length * 3), 'rewrite', c)).toEqual({ ok: false, reason: 'length changed too much' });
  });

  it('checks an outline', () => {
    expect(checkOutput('## Why\n- the goal\n## How\n- steps\n- risks', 'outline', ctx()).ok).toBe(true);
    expect(checkOutput('## Only one\n- a', 'outline', ctx())).toEqual({ ok: false, reason: 'wrong number of sections' });
    expect(checkOutput('## A\n- a\n## B\nA paragraph of prose here.', 'outline', ctx())).toEqual({ ok: false, reason: 'not an outline' });
  });
});

describe('inserting a continuation', () => {
  it('joins a finished sentence inline, or starts a new paragraph', () => {
    expect(joinContinuation('river.', ctx({ before: 'We walked to the' }))).toEqual({ text: ' river.', inline: true });
    expect(joinContinuation(', then home.', ctx({ before: 'We walked' }))).toEqual({ text: ', then home.', inline: true });
    expect(joinContinuation('Next day.', ctx({ before: 'Done.' }))).toEqual({ text: 'Next day.', inline: false });
  });
});

describe('continuation cleanup', () => {
  it('drops a short echo at a word boundary and an unfinished last sentence', () => {
    const c = ctx({ before: 'We will walk to the' });
    expect(cleanOutput('walk to the river at sunset. It is the best view. And then', 'continue', c, false)).toBe(
      'river at sunset. It is the best view.',
    );
    // "the" inside "theatre" is not an echo.
    expect(cleanOutput('theatre tonight.', 'continue', ctx({ before: 'We go to the' }), false)).toBe('theatre tonight.');
    expect(cleanOutput('river', 'continue', c, false)).toBe('river');
    expect(cleanOutput('river and', 'continue', c, true)).toBe('');
  });
});

describe('review fixes', () => {
  it('needs a matching closing fence', () => {
    expect(markdownProblem('```js\ncode\n~~~\n\nMore text.')).toBe('unclosed code block');
    expect(markdownProblem('````\n```\ninner\n```\n````')).toBeNull();
    expect(markdownProblem('~~~\ncode\n~~~')).toBeNull();
  });

  it('finds fences inside list items and quotes', () => {
    expect(markdownProblem('- Item\n\n    ```js\n    const x = 1;')).toBe('unclosed code block');
    expect(markdownProblem('- Item\n\n    ```js\n    const x = 1;\n    ```')).toBeNull();
    expect(markdownProblem('1. ```\n   code')).toBe('unclosed code block');
    expect(markdownProblem('> ```\n> code\n> ```')).toBeNull();
  });

  it("doesn't let a list marker or another container close an outer fence", () => {
    expect(markdownProblem('```\n- ```\nHello.')).toBe('unclosed code block');
    expect(markdownProblem('```\n> ```\nHello.')).toBe('unclosed code block');
    expect(markdownProblem('```\n    ```\nHello.')).toBe('unclosed code block');
    expect(markdownProblem('```\n- item\n```')).toBeNull();
    expect(markdownProblem('Intro\n\n    ```\n```\ncode')).toBe('unclosed code block');
    expect(markdownProblem('Intro\n\n    ```\n    indented code')).toBe('unclosed code block');
    expect(markdownProblem('- Item\n\n    ```js\n    const x = 1;\n    ```')).toBeNull();
    expect(markdownProblem('- Item\n\n  ```\n  code\n  ```')).toBeNull();
  });

  it('keeps an inline rewrite to one block', () => {
    const within = ctx({ selected: '## A sufficiently long section heading', inline: true });
    expect(checkOutput('## A clearer section heading\nAdditional explanation here.', 'rewrite', within).ok).toBe(false);
    const para = ctx({ selected: 'The budget meeting ran long and nobody knew why it did.', inline: true });
    expect(checkOutput('The budget meeting ran long,\n- and nobody knew why.', 'rewrite', para).ok).toBe(false);
    expect(checkOutput('The budget meeting ran long, and\nnobody could say why.', 'rewrite', para).ok).toBe(true);
  });

  it('keeps headings in a block rewrite, and allows one inside a heading', () => {
    const block = ctx({ selected: '## A sufficiently long section heading', inline: false });
    expect(checkOutput('A plain rewrite of the section heading', 'rewrite', block)).toEqual({ ok: false, reason: 'drops a heading' });
    expect(checkOutput('## A clearer and better section heading', 'rewrite', block).ok).toBe(true);
    const within = ctx({ selected: '## A sufficiently long section heading', inline: true });
    expect(checkOutput('## A clearer and better section heading', 'rewrite', within).ok).toBe(true);
    expect(checkOutput('### Another heading entirely here', 'rewrite', ctx({ selected: 'Plain words in a paragraph here.', inline: true })).ok).toBe(false);
  });
});


describe('writing help on a slide', () => {
  it('knows when the cursor is inside a code block', () => {
    expect(inCodeBlock('## Code\n\n```js\nconst a = 1;\n')).toBe(true);
    expect(inCodeBlock('## Code\n\n```js\nconst a = 1;\n```\n')).toBe(false);
    // A fence in a speaker note isn't code on the slide, once the notes are taken out.
    const noted = '# A\n\n<!--\n```\nexample\n-->\n\n- Existing bullet';
    expect(inCodeBlock(stripComments(noted))).toBe(false);
    expect(inCodeBlock(stripComments(`${noted}\n\n\`\`\`\ncode`))).toBe(true);
    expect(inCodeBlock('## Plain\n\n- a\n')).toBe(false);
  });

  const slide = (over: Partial<WriteContext> = {}) => ctx({ kind: 'slides', title: 'Q3 review', before: '## Results\n\n- Revenue up', ...over });

  it('asks for bullet points, not a paragraph, and never an outline', () => {
    const req = buildRequest('continue', slide(), 4000);
    expect(req.turns[1]!.content).toMatch(/Deck title: Q3 review/);
    expect(req.turns[1]!.content).toMatch(/bullet points for this slide/);
    expect(availableActions(slide({ before: '', title: 'Q3 review' }), 4)).toEqual([]);
  });

  it('keeps only bullet replies, and puts them on new lines', () => {
    expect(checkOutput('- Churn down\n* Costs flat', 'continue', slide())).toEqual({ ok: true, text: '- Churn down\n- Costs flat' });
    expect(checkOutput('Churn went down a lot this quarter.', 'continue', slide()).ok).toBe(false);
    expect(checkOutput('- a\n- b\n- c\n- d\n- e', 'continue', slide()).ok).toBe(false);
    expect(joinContinuation('- Churn down', slide())).toEqual({ text: '- Churn down', inline: false });
  });

  it('turns down a rule dressed as a bullet, which would start a new slide', () => {
    for (const line of ['- ---', '- - -', '* * *', '- ***', '* - -', '+ - -']) expect(checkOutput(line, 'continue', slide()).ok).toBe(false);
    expect(checkOutput('- Costs - flat', 'continue', slide()).ok).toBe(true);
    // A heading in a bullet would start a slide under headingDivider.
    for (const line of ['- ## New heading', '- > ## Next', '- - ## Next', '* 1. ## Next'])
      expect(checkOutput(line, 'continue', slide()).ok, line).toBe(false);
    expect(checkOutput('- #1 priority', 'continue', slide()).ok).toBe(true);
  });

  it('keeps every bullet whole: they are phrases, not sentences', () => {
    const heading = slide({ before: '## Results' });
    expect(cleanOutput('- Revenue up 12%.\n- Costs flat', 'continue', heading, false)).toBe('- Revenue up 12%.\n- Costs flat');
    expect(cleanOutput('- U.S. market expansion', 'continue', heading, false)).toBe('- U.S. market expansion');
    // Cut off: the unfinished last bullet goes.
    expect(cleanOutput('- Revenue up 12%\n- Costs fl', 'continue', heading, true)).toBe('- Revenue up 12%');
    // Cut off right after a line break: the last bullet is whole and stays.
    expect(cleanOutput('- Revenue up\n- Costs flat\n', 'continue', heading, true)).toBe('- Revenue up\n- Costs flat');
    expect(cleanOutput('- Costs flat\n', 'continue', heading, true)).toBe('- Costs flat');
    // A document still ends at a whole sentence.
    expect(cleanOutput('Revenue rose. Costs fl', 'continue', ctx({ before: 'Intro.' }), true)).toBe('Revenue rose.');
  });
});
