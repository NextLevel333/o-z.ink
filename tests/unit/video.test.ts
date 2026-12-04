import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createMockStore } from '../../src/admin/mock-store';
import { canStoreAsIs, containsHevc, fitVideoSize, isVideoFile, targetVideoBitrate, validateVideoFile } from '../../src/admin/video';
import { selectPlaying } from '../../src/lib/autoplay';

describe('video validation and sizing', () => {
  it('accepts mp4/mov/webm and rejects others', () => {
    expect(validateVideoFile({ name: 'a.mov', type: 'video/quicktime', size: 5 })).toBeNull();
    expect(validateVideoFile({ name: 'a.mp4', type: '', size: 5 })).toBeNull();
    expect(validateVideoFile({ name: 'a.avi', type: 'video/x-msvideo', size: 5 })).toMatch(/Unsupported/);
    expect(isVideoFile({ name: 'x.webm', type: '' })).toBe(true);
    expect(isVideoFile({ name: 'x.jpg', type: 'image/jpeg' })).toBe(false);
  });
  it('fits 1080p in any orientation', () => {
    expect(fitVideoSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(fitVideoSize(2160, 3840)).toEqual({ width: 1080, height: 1920 });
    expect(fitVideoSize(2160, 2160)).toEqual({ width: 1080, height: 1080 });
    expect(fitVideoSize(1280, 720)).toEqual({ width: 1280, height: 720 });
  });
  it('keeps bitrate within the size budget', () => {
    expect(targetVideoBitrate(60) * 60 / 8).toBeLessThan(25 * 1024 * 1024);
  });
  it('re-encodes HEVC, oversized or unsupported containers', () => {
    expect(containsHevc(new TextEncoder().encode('xxxxhvc1yyyy'))).toBe(true);
    expect(containsHevc(new TextEncoder().encode('xxxxavc1yyyy'))).toBe(false);
    const info = { width: 1280, height: 720, duration: 10 };
    expect(canStoreAsIs({ name: 'a.mp4', type: 'video/mp4', size: 1e6 }, info, false)).toBe(true);
    expect(canStoreAsIs({ name: 'a.mp4', type: 'video/mp4', size: 1e6 }, info, true)).toBe(false);
    expect(canStoreAsIs({ name: 'a.mp4', type: 'video/mp4', size: 30e6 }, info, false)).toBe(false);
    expect(canStoreAsIs({ name: 'a.mov', type: 'video/quicktime', size: 1e6 }, info, false)).toBe(false);
    expect(canStoreAsIs({ name: 'a.mp4', type: 'video/mp4', size: 1e6 }, { ...info, width: 3840, height: 2160 }, false)).toBe(false);
  });
});

describe('autoplay selection', () => {
  const c = (item: string, ratio: number, playing = false, order = 0) => ({ item, ratio, playing, order });
  it('starts at 60% visible, never more than two', () => {
    expect([...selectPlaying([c('a', 0.59), c('b', 0.6)])]).toEqual(['b']);
    expect(selectPlaying([c('a', 1, false, 0), c('b', 0.9, false, 1), c('c', 0.8, false, 2)]).size).toBe(2);
  });
  it('keeps a playing video until nearly gone', () => {
    expect(selectPlaying([c('a', 0.3, true)]).has('a')).toBe(true);
    expect(selectPlaying([c('a', 0.1, true)]).has('a')).toBe(false);
  });
});

describe('migration', () => {
  const sql = readFileSync('supabase/migrations/20261204000000_video_support.sql', 'utf8');
  it('is additive and keeps media private', () => {
    expect(sql).not.toMatch(/drop\s+(table|column)/i);
    expect(sql).not.toMatch(/grant\s+(insert|update|delete|all)[^;]*to\s+(anon|public)/i);
    expect(sql).toMatch(/26214400/);
    expect(sql).toMatch(/is_published_media/);
  });
});

describe('mock store video', () => {
  it('creates a video artwork with autoplay on and toggles it', async () => {
    vi.stubGlobal(
      'FileReader',
      class {
        result = 'data:,';
        onload?: () => void;
        readAsDataURL() {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const s = createMockStore();
    await s.demoSignIn!();
    const poster = { master: new Blob(['m']), variants: [{ width: 480, blob: new Blob(['p']) }] } as never;
    const a = await s.createVideoArtwork(
      'clip',
      { video: new Blob(['v']), ext: 'webm', mime: 'video/webm', width: 10, height: 10, durationSeconds: 3, poster, compressed: false } as never,
      () => undefined,
    );
    expect(a.kind).toBe('video');
    expect(a.autoplay).toBe(true);
    await s.updateArtwork(a.id, { autoplay: false });
    expect((await s.listArtworks()).find((x) => x.id === a.id)?.autoplay).toBe(false);
  });
});
