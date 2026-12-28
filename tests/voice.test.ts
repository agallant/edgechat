import { describe, expect, it, vi } from 'vitest';
import { canRecord, cleanTranscript, hear, VoiceTicket, type Recording } from '../src/voice/speech';

describe('voice input', () => {
  it('drops Whisper’s markers for sounds that aren’t words', () => {
    expect(cleanTranscript(' [BLANK_AUDIO] ')).toBe('');
    expect(cleanTranscript('(music) Hello   there [applause]')).toBe('Hello there');
    expect(cleanTranscript('What is 15% (of 240)?')).toBe('What is 15% (of 240)?');
  });

  it('is offered only where the browser can record', () => {
    // No microphone API in the test environment.
    expect(canRecord()).toBe(false);
  });

  it('starts even when storage is blocked, asking again for the download', async () => {
    vi.resetModules();
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      const speech = await import('../src/voice/speech');
      expect(speech.voiceAccepted.value).toBe(false);
      speech.acceptVoice();
      expect(speech.voiceAccepted.value).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('drops text from a recording once the chat changes, even before any effect runs', () => {
    const ticket = new VoiceTicket();
    ticket.see('a');
    const live = ticket.take();
    ticket.see('a'); // re-render of the same chat
    expect(live()).toBe(true);
    ticket.see('b'); // render of another chat: the transcript that finishes now is dropped
    expect(live()).toBe(false);
    ticket.see('a'); // coming back doesn't revive it
    expect(live()).toBe(false);
    const again = ticket.take();
    ticket.drop(); // cancel or unmount
    expect(again()).toBe(false);
  });

  it('keeps voice input when sending from the empty draft creates the chat', () => {
    const ticket = new VoiceTicket();
    ticket.see(null);
    const live = ticket.take();
    const switches = ticket.switches;
    ticket.see('new', 'new'); // the first message named the chat
    expect(live()).toBe(true);
    expect(ticket.switches).toBe(switches);
    ticket.see(null, 'new'); // a new chat from the menu
    ticket.see('old', 'new'); // and then picking an existing one is a switch
    expect(live()).toBe(false);
    expect(ticket.switches).toBe(switches + 2);
  });

  it('lets a created chat take over from the draft only once', () => {
    const ticket = new VoiceTicket();
    ticket.see(null);
    ticket.see('a', 'a'); // the first message created chat a
    ticket.see(null, 'a'); // New chat
    const live = ticket.take(); // a recording in the new draft
    ticket.see('a', 'a'); // picking chat a from the list is a switch, not a creation
    expect(live()).toBe(false);
  });

  describe('a transcript that finishes after a chat switch renders', () => {
    const recording = (): Recording => ({ stop: async () => new Float32Array(16), cancel: () => {} });
    /** A transcription that finishes only when the test says so. */
    const pending = () => {
      let finish!: (text: string) => void;
      const work = new Promise<string>((resolve) => (finish = resolve));
      return { work, finish };
    };

    it('is dropped when another chat was rendered meanwhile, with no effect run', async () => {
      const ticket = new VoiceTicket();
      ticket.see('a');
      const t = pending();
      const heard = hear(recording(), ticket.take(), () => t.work);
      ticket.see('b'); // the render of the other chat; its cleanup effect hasn't run
      t.finish(' hello there ');
      expect(await heard).toBeNull();
    });

    it('lands when the chat stayed, or was just created by the first message', async () => {
      const ticket = new VoiceTicket();
      ticket.see(null);
      const t = pending();
      const heard = hear(recording(), ticket.take(), () => t.work);
      ticket.see('new', 'new');
      t.finish(' hello [BLANK_AUDIO] there ');
      expect(await heard).toBe('hello there');
    });
  });
});
