/**
 * Phones: the on-screen return key adds a line and the button sends, as in other chat apps,
 * since an on-screen keyboard has no Shift+Enter. Everywhere else, tablets included (an iPad is
 * a touch screen but is often used with a keyboard), Enter sends and Shift+Enter adds a line.
 */
export function isPhone(): boolean {
  if (typeof matchMedia === 'undefined' || typeof screen === 'undefined') return false;
  return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
}

export function enterSends(e: { key: string; shiftKey: boolean; isComposing: boolean }, phone: boolean): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing && !phone;
}
