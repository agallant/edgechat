import { describe, expect, it } from 'vitest';
import { parseCollections } from '../src/zim/collections';

describe('the list of collections', () => {
  it('keeps well-formed entries and drops anything else', () => {
    const good = { id: 'a', file: 'a.zim', title: 'A', size: 1, addedAt: 2 };
    expect(parseCollections(JSON.stringify([good, { id: 'b' }, null, { ...good, file: '../escape.zim' }]))).toEqual([good]);
    expect(parseCollections('not json')).toEqual([]);
    expect(parseCollections('{"a":1}')).toEqual([]);
    expect(parseCollections(null)).toEqual([]);
  });
});
