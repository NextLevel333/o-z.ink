import type { ProcessedImage } from './types';

export const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
export const MAX_BYTES = 30 * 1024 * 1024;
export const MAX_PIXELS = 100_000_000;
export const MASTER_EDGE = 2400;
export const VARIANT_WIDTHS = [480, 800, 1200] as const;

const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const EXT = /\.(jpe?g|png|webp|heic|heif)$/i;

export const HEIC_HELP =
  'This phone photo format (HEIC) is not supported by this browser. On iPhone choose Settings → Camera → Formats → "Most Compatible", or pick the photo from the library (iOS converts it automatically). You can also export it as JPEG first.';

export const isHeic = (file: { name: string; type: string }) =>
  /image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

/** Returns a user-facing problem, or null if the file may be processed. */
export function validateFile(file: { name: string; type: string; size: number }): string | null {
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_BYTES) return `Too large (${(file.size / 1048576).toFixed(0)} MB). The limit is ${MAX_BYTES / 1048576} MB.`;
  if (!(TYPES.has(file.type) || (!file.type && EXT.test(file.name)))) {
    return 'Unsupported file type. Use JPEG, PNG, WebP or HEIC photos.';
  }
  return null;
}

/** Scales (w, h) so the longest edge is at most `max`; never upscales. */
export function fitSize(w: number, h: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Variant widths that do not upscale the source (always at least the smallest). */
export const variantWidthsFor = (sourceWidth: number): number[] => {
  const fit = VARIANT_WIDTHS.filter((w) => w <= sourceWidth);
  return fit.length ? [...fit] : [VARIANT_WIDTHS[0]];
};

function toBlob(canvas: HTMLCanvasElement | OffscreenCanvas, quality: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/webp', quality });
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image.'))), 'image/webp', quality),
  );
}

function draw(bitmap: ImageBitmap, width: number, height: number) {
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas === 'undefined' ? Object.assign(document.createElement('canvas'), { width, height }) : new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error('Image processing is not available in this browser.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

/**
 * Decodes (honouring EXIF orientation), resizes and re-encodes as WebP. Re-encoding through a canvas
 * drops all metadata (EXIF, GPS, camera and software tags).
 */
export async function processImage(file: File, onStep?: (done: number, total: number) => void): Promise<ProcessedImage> {
  const problem = validateFile(file);
  if (problem) throw new Error(problem);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(isHeic(file) ? HEIC_HELP : 'This image could not be read. Try a JPEG or PNG version of it.');
  }
  try {
    if (bitmap.width * bitmap.height > MAX_PIXELS) throw new Error('The image dimensions are too large.');
    const widths = variantWidthsFor(bitmap.width);
    const total = widths.length + 1;
    let done = 0;
    const step = () => onStep?.(++done, total);

    const m = fitSize(bitmap.width, bitmap.height, MASTER_EDGE);
    const master = await toBlob(draw(bitmap, m.width, m.height), 0.88);
    step();
    const variants: ProcessedImage['variants'] = [];
    for (const w of widths) {
      const h = Math.round((bitmap.height * w) / bitmap.width);
      variants.push({ width: w, blob: await toBlob(draw(bitmap, w, h), 0.82) });
      step();
    }
    return { width: m.width, height: m.height, master, variants };
  } finally {
    bitmap.close();
  }
}
