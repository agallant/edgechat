/**
 * Photos attached to a message: shrunk on the device to a JPEG of at most 1024 pixels a side, kept
 * in the chat as a data URL (so it's in backups and works offline), and read by the vision model.
 */

export const MAX_SIDE = 1024;
/** A shrunk photo is well under this; anything larger in a backup file is dropped. */
export const MAX_PHOTO_CHARS = 1_500_000;

export function isPhotoDataUrl(s: unknown): s is string {
  return typeof s === 'string' && s.length <= MAX_PHOTO_CHARS && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(s);
}

/** The size to draw a `w` × `h` image at, so its longer side is at most `max`. */
export function fitWithin(w: number, h: number, max = MAX_SIDE): { w: number; h: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** A picked image file as a small JPEG data URL, turned the right way up. */
export async function shrinkPhoto(file: Blob): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('That isn’t a picture.');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('That picture couldn’t be read. Try a JPEG or PNG.');
  }
  const { w, h } = fitWithin(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser can’t prepare pictures.');
  // A white page under transparent PNGs, which JPEG would otherwise turn black.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

/** A data URL's bytes, for the worker. */
export function dataUrlToBlob(url: string): Blob {
  const [head, body = ''] = url.split(',', 2);
  const type = /^data:([^;]+)/.exec(head ?? '')?.[1] ?? 'image/jpeg';
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
