import { describe, expect, it } from 'vitest';
import { alphaOf, answerColor, contrastRatio, detectColor, hslToRgb, parseColor, rgbToHsl, toHex } from '../src/onebox/colors';
import { DEFAULT_TOOLS, route } from '../src/onebox/router';
import { parseExport } from '../src/chat/store';

const answer = (q: string) => {
  const i = detectColor(q);
  if (!i) throw new Error(`not detected: ${q}`);
  return answerColor(i);
};

describe('colors', () => {
  it('parses and converts', () => {
    expect(parseColor('#f80')).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseColor('rgb(255 136 0 / 50%)')).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseColor('hsl(210deg, 60%, 50%)')).toEqual({ r: 51, g: 128, b: 204 });
    expect(parseColor('rgb(300, 0, 0)')).toBeNull();
    expect(toHex({ r: 51, g: 102, b: 204 })).toBe('#3366cc');
    expect(rgbToHsl({ r: 51, g: 102, b: 204 })).toEqual({ h: 220, s: 60, l: 50 });
    for (const hex of ['#000000', '#ffffff', '#ff0000', '#3366cc', '#7f7f7f']) {
      const c = parseColor(hex);
      if (!c) throw new Error(hex);
      const { h, s, l } = rgbToHsl(c);
      const back = hslToRgb(h, s, l);
      for (const k of ['r', 'g', 'b'] as const) expect(Math.abs(back[k] - c[k])).toBeLessThanOrEqual(3);
    }
  });

  it('computes WCAG contrast', () => {
    expect(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(21, 5);
    expect(contrastRatio({ r: 119, g: 119, b: 119 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(4.48, 2);
  });

  it('answers conversions', () => {
    const a = answer('#ff8800 to rgb');
    expect(a.card?.headline).toBe('rgb(255, 136, 0)');
    expect(a.card?.swatch).toBe('#ff8800');
    expect(answer('rgb(51, 102, 204) in hex').card?.headline).toBe('#3366cc');
    expect(answer('convert hsl(0, 100%, 50%) to hex').card?.headline).toBe('#ff0000');
    expect(answer('what color is #3366cc').card?.rows).toEqual([
      { label: 'RGB', value: 'rgb(51, 102, 204)' },
      { label: 'HSL', value: 'hsl(220, 60%, 50%)' },
    ]);
  });

  it('answers contrast', () => {
    const a = answer('contrast between #777 and #fff');
    expect(a.card?.headline).toBe('4.48:1');
    expect(a.card?.rows?.[0]).toEqual({ label: 'Normal text, AA (4.5:1)', value: 'fail' });
    expect(a.card?.swatch).toBe('#ffffff');
    expect(a.card?.swatchText).toBe('#777777');
    expect(answer('is #333 on #fff readable').card?.rows?.[1]?.value).toBe('pass');
    // #767676 is the lightest grey that passes AA on white.
    const near = answer('contrast of #767676 on #fff');
    expect(near.card?.headline).toBe('4.54:1');
    expect(near.card?.rows?.[0]?.value).toBe('pass');
    expect(detectColor('ff8800 to rgb')).toBeNull();
  });

  it('leaves contrast with see-through colors to the model', () => {
    expect(alphaOf('rgb(0 0 0 / 0)')).toBe(0);
    expect(alphaOf('rgba(0, 0, 0, 50%)')).toBe(0.5);
    expect(alphaOf('hsla(0, 0%, 0%, 1)')).toBe(1);
    expect(alphaOf('rgb(0, 0, 0)')).toBe(1);
    expect(detectColor('contrast between rgb(0 0 0 / 0) and #fff')).toBeNull();
    expect(detectColor('contrast between #000 and hsla(0, 0%, 100%, 0.5)')).toBeNull();
    // Fully opaque alpha is still an ordinary color.
    expect(answer('contrast between rgb(0 0 0 / 100%) and #fff').card?.headline).toBe('21.00:1');
    // Conversions keep working with alpha.
    expect(detectColor('rgb(255 136 0 / 50%) to hex')).toMatchObject({ kind: 'convert' });
  });

  it('shows a color on "show me"', () => {
    expect(detectColor('show me #3366cc')).toMatchObject({ kind: 'convert', to: 'all', input: '#3366cc' });
    expect(detectColor('show #3366cc')).toMatchObject({ kind: 'convert', to: 'all' });
    expect(detectColor('what is #3366cc')).toBeNull();
  });

  it('leaves the rest alone', () => {
    expect(detectColor('what color is the sky')).toBeNull();
    expect(detectColor('color 123')).toBeNull();
    expect(detectColor('#ff8800 on #000')).toBeNull();
    expect(route('255 in hex', DEFAULT_TOOLS)?.tool).toBe('numbers');
    expect(route('#ff8800 to rgb', DEFAULT_TOOLS)?.tool).toBe('colors');
  });

  it('keeps only safe swatches from an imported file', () => {
    const msg = (swatch: unknown) => ({
      id: 'm',
      role: 'assistant',
      content: 'x',
      createdAt: 1,
      meta: { tool: 'colors', card: { label: 'Color', headline: 'x', swatch, swatchText: '#000000' } },
    });
    const file = {
      app: 'edgechat',
      conversations: [
        { id: 'a', title: 'a', createdAt: 1, updatedAt: 1, messages: [msg('#aabbcc')] },
        { id: 'b', title: 'b', createdAt: 1, updatedAt: 1, messages: [msg('red; background: url(x)')] },
      ],
    };
    const out = parseExport(file);
    expect(out[0]?.messages[0]?.meta?.card).toMatchObject({ swatch: '#aabbcc', swatchText: '#000000' });
    expect(out[1]?.messages[0]?.meta?.card?.swatch).toBeUndefined();
    expect(out[1]?.messages[0]?.meta?.card?.swatchText).toBeUndefined();
  });
});
