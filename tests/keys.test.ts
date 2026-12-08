import { describe, expect, it } from 'vitest';
import { enterSends } from '../src/ui/keys';

const key = (k: string, shiftKey = false, isComposing = false) => ({ key: k, shiftKey, isComposing });

describe('composer keys', () => {
  it('sends on Enter, including on a tablet', () => {
    expect(enterSends(key('Enter'), false)).toBe(true);
  });
  it('adds a line on Shift+Enter', () => {
    expect(enterSends(key('Enter', true), false)).toBe(false);
  });
  it('leaves Enter alone while an input method is composing', () => {
    expect(enterSends(key('Enter', false, true), false)).toBe(false);
  });
  it('lets the return key add a line on a phone, where the button sends', () => {
    expect(enterSends(key('Enter'), true)).toBe(false);
  });
  it('ignores other keys', () => {
    expect(enterSends(key('a'), false)).toBe(false);
  });
});
