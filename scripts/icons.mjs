// Renders the PNG app icons from public/icons/icon.svg. Run after changing the SVG:
//   node scripts/icons.mjs
// (sharp comes with transformers.js's dependencies; the PNGs are committed.)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = new URL('../public/icons/', import.meta.url);
const svg = readFileSync(new URL('icon.svg', dir), 'utf8');
// Square, full-bleed artwork for icons the OS masks itself (maskable, Apple touch icon).
const bleed = svg.replace('rx="112"', 'rx="0"');
// Maskable icons need their content inside the central 80% safe zone.
const maskable = bleed
  .replace(/(<rect[^>]*\/>)/, '$1<g transform="translate(51.2 51.2) scale(0.8)">')
  .replace('</svg>', '</g></svg>');

const out = [
  ['icon-192.png', svg, 192],
  ['icon-512.png', svg, 512],
  ['icon-maskable-512.png', maskable, 512],
  ['apple-touch-icon.png', bleed, 180],
];
for (const [name, src, size] of out) {
  await sharp(Buffer.from(src)).resize(size, size).png().toFile(fileURLToPath(new URL(name, dir)));
  console.log('wrote', name);
}
