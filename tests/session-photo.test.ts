import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/llm/engine', async () => {
  const { signal: sig } = await import('@preact/signals');
  const { vi: v } = await import('vitest');
  return { engine: sig({ kind: 'idle' }), loadedModel: sig(null), caps: sig(null), generate: v.fn(), interrupt: v.fn() };
});

const asked = vi.hoisted(() => ({ calls: [] as { image: string; question: string }[], fail: null as Error | null }));
vi.mock('../src/vision/vision', async (orig) => ({
  ...(await orig<typeof import('../src/vision/vision')>()),
  askAboutPhoto: async (image: string, question: string, { onToken }: { onToken: (t: string) => void }) => {
    asked.calls.push({ image, question });
    if (asked.fail) throw asked.fail;
    onToken(' A honey');
    onToken(' bee.');
  },
}));

const session = await import('../src/chat/session');
const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

beforeEach(() => {
  asked.calls = [];
  asked.fail = null;
  session.newChat();
});

describe('a question about a photo', () => {
  it('is answered by the vision model, even with no chat model, and keeps the photo', async () => {
    await session.send('What insect is this?', photo);
    expect(asked.calls).toEqual([{ image: photo, question: 'What insect is this?' }]);
    const [user, reply] = session.active.value!.messages;
    expect(user?.image).toBe(photo);
    expect(reply?.content).toBe('A honey bee.');
    expect(reply?.meta?.model).toBe('SmolVLM 256M');
  });

  it('asks for a description when there’s no question, and isn’t sent to a tool', async () => {
    await session.send('', photo);
    expect(asked.calls[0]?.question).toBe('Describe this picture.');
    // "weather in Paris" with a photo is still a question about the photo.
    await session.send('weather in Paris?', photo);
    expect(asked.calls[1]?.question).toBe('weather in Paris?');
    expect(session.active.value!.messages.at(-1)?.meta?.tool).toBeUndefined();
  });

  it('regenerates with the photo', async () => {
    await session.send('What is it?', photo);
    await session.regenerate();
    expect(asked.calls).toHaveLength(2);
    expect(asked.calls[1]?.image).toBe(photo);
  });

  it('says what went wrong', async () => {
    asked.fail = new Error('out of memory');
    await session.send('What is it?', photo);
    expect(session.active.value!.messages.at(-1)?.meta?.error).toBe('out of memory');
  });
});
