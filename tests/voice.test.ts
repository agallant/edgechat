import { describe, expect, it } from 'vitest';
import { canRecord, cleanTranscript } from '../src/voice/speech';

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
});
