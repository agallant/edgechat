import { it, expect } from "vitest";
import { plainTitle } from "../src/onebox/books";
// CodeQL: the attribute part of the tag pattern must not backtrack on crafted titles.
it("plainTitle stays fast on crafted attribute runs", () => {
  for (const s of [
    "<p -=" + '"" -='.repeat(5000),
    "<p a" + "=b a".repeat(5000),
    "<i " + 'a="x" '.repeat(5000),
    "<p" + " ".repeat(20000),
  ]) {
    const t = performance.now();
    plainTitle(s);
    expect(performance.now() - t).toBeLessThan(200);
  }
  expect(plainTitle('<span class="x" data-a=b>t</span>')).toBe("t");
});

it('plainTitle strips MathML fences and only the jats: and mml: prefixes', () => {
  expect(plainTitle('<mml:mfenced open="(" close=")"><mml:mi>x</mml:mi></mml:mfenced> bounds')).toBe('x bounds');
  expect(plainTitle('x<foo:b>0')).toBe('x＜foo:b＞0');
  expect(plainTitle('<jats:sub>2</jats:sub>')).toBe('2');
});
