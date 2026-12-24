import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/chat/store';
import { dataUrlToBlob, fitWithin, isPhotoDataUrl, MAX_PHOTO_CHARS } from '../src/vision/photo';

const tiny = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

describe('photos in messages', () => {
  it('accepts only small image data URLs', () => {
    expect(isPhotoDataUrl(tiny)).toBe(true);
    expect(isPhotoDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isPhotoDataUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isPhotoDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isPhotoDataUrl('https://example.com/a.jpg')).toBe(false);
    expect(isPhotoDataUrl(`data:image/jpeg;base64,${'A'.repeat(MAX_PHOTO_CHARS)}`)).toBe(false);
    expect(isPhotoDataUrl(42)).toBe(false);
  });

  it('shrinks to fit, keeping the shape', () => {
    expect(fitWithin(4000, 3000)).toEqual({ w: 1024, h: 768 });
    expect(fitWithin(600, 2400)).toEqual({ w: 256, h: 1024 });
    expect(fitWithin(300, 200)).toEqual({ w: 300, h: 200 });
  });

  it('turns a data URL back into bytes', async () => {
    const b = dataUrlToBlob('data:image/png;base64,aGk=');
    expect(b.type).toBe('image/png');
    expect(await b.text()).toBe('hi');
  });

  it('keeps a user message’s photo in backups, and drops anything else', () => {
    const file = {
      app: 'edgechat',
      version: 1,
      conversations: [
        {
          id: 'c',
          title: 'Bee',
          createdAt: 1,
          updatedAt: 2,
          messages: [
            { id: 'u', role: 'user', content: 'What insect?', createdAt: 1, image: tiny },
            { id: 'a', role: 'assistant', content: 'A bee.', createdAt: 2, image: tiny },
            { id: 'u2', role: 'user', content: 'And this?', createdAt: 3, image: 'javascript:alert(1)' },
          ],
        },
      ],
    };
    const [c] = parseExport(file);
    expect(c!.messages[0]!.image).toBe(tiny);
    expect(c!.messages[1]).not.toHaveProperty('image');
    expect(c!.messages[2]).not.toHaveProperty('image');
  });
});
