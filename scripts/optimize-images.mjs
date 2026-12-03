// Generates responsive WebP copies of PUBLISHED artwork into public/art/.
// Originals in images/ and public/images/ are only read, never modified.
// Re-runnable: output is overwritten deterministically. Run with: npm run images
import { mkdirSync, readFileSync } from 'node:fs';
import sharp from 'sharp';

const WIDTHS = [480, 800, 1200];
const { artworks } = JSON.parse(readFileSync('src/data/artworks.json', 'utf8'));
const published = artworks.filter((a) => a.status === 'published');

mkdirSync('public/art', { recursive: true });
let bytes = 0;
for (const art of published) {
  for (const width of WIDTHS) {
    // .rotate() applies EXIF orientation; metadata is stripped by default.
    const info = await sharp(art.file)
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 82, effort: 5 })
      .toFile(`public/art/${art.slug}-${width}.webp`);
    bytes += info.size;
  }
}

// Social preview card (1200x630): featured piece on ink black.
const hero = published[0];
const art = await sharp(hero.file).resize({ height: 630 }).toBuffer();
await sharp({ create: { width: 1200, height: 630, channels: 3, background: '#07070a' } })
  .composite([{ input: art, gravity: 'east' }])
  .jpeg({ quality: 84 })
  .toFile('public/og.jpg');

console.log(`${published.length} artworks x ${WIDTHS.length} sizes, ${(bytes / 1e6).toFixed(1)} MB total`);
