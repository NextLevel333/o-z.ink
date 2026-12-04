import { processImage } from './image';
import type { ProcessedVideo } from './types';

export const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v';
export const MAX_SECONDS = 60;
export const DURATION_TOLERANCE = 0.5;
export const MAX_OUT_BYTES = 25 * 1024 * 1024; // matches the storage bucket limit
export const MAX_IN_BYTES = 1024 * 1024 * 1024;
export const MAX_LONG_EDGE = 1920;
export const MAX_SHORT_EDGE = 1080;
const BUDGET_BYTES = 22 * 1024 * 1024; // leaves headroom for audio and container overhead
const AUDIO_BPS = 96_000;

export const VIDEO_HELP =
  'This video could not be prepared in this browser. Export or convert it to MP4 (H.264) first: on iPhone choose Settings → Camera → Formats → "Most Compatible" or share it from Photos with "Automatic" compatibility; on a computer use HandBrake or the built-in video editor. Videos must be 60 seconds or shorter. You can also trim it in Photos or Google Photos, then upload again.';

const EXT = /\.(mp4|m4v|mov|webm)$/i;
const TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']);

export const isVideoFile = (file: { name: string; type: string }) => file.type.startsWith('video/') || EXT.test(file.name);

/** Returns a user-facing problem, or null if the file may be processed. */
export function validateVideoFile(file: { name: string; type: string; size: number }): string | null {
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_IN_BYTES) return `Too large (${(file.size / 1048576).toFixed(0)} MB). Trim or export a shorter video first (limit ${MAX_IN_BYTES / 1048576} MB).`;
  if (!(TYPES.has(file.type) || (!file.type && EXT.test(file.name)))) return 'Unsupported video type. Use MP4, MOV or WebM.';
  return null;
}

export const tooLongMessage = (seconds: number) =>
  `This video is ${Math.round(seconds)} seconds long. The limit is ${MAX_SECONDS} seconds. Trim it in Photos, Google Photos or any video editor, then upload it again.`;

/** Scales so the long edge is at most 1920 and the short edge at most 1080 (1080p, any orientation); even sizes. */
export function fitVideoSize(w: number, h: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_LONG_EDGE / Math.max(w, h), MAX_SHORT_EDGE / Math.min(w, h));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(w), height: even(h) };
}

/** Video bitrate that keeps a clip of this length under the storage limit (with audio). */
export function targetVideoBitrate(durationSeconds: number): number {
  const total = (BUDGET_BYTES * 8) / Math.max(1, durationSeconds);
  return Math.round(Math.min(6_000_000, Math.max(600_000, total - AUDIO_BPS)));
}

/** HEVC/H.265 plays in Safari but not in most Chrome/Firefox installs, so it is always re-encoded. */
export function containsHevc(bytes: Uint8Array): boolean {
  const tags = ['hvc1', 'hev1', 'dvh1', 'dvhe'];
  for (let i = 0; i + 4 <= bytes.length; i++) {
    const c = bytes[i];
    if (c !== 0x68 && c !== 0x64) continue; // 'h' or 'd'
    const tag = String.fromCharCode(c, bytes[i + 1], bytes[i + 2], bytes[i + 3]);
    if (tags.includes(tag)) return true;
  }
  return false;
}

export interface VideoInfo {
  width: number;
  height: number;
  duration: number;
}

/** True when the original file can be stored as-is (already browser-compatible, small and 1080p or less). */
export function canStoreAsIs(file: { name: string; type: string; size: number }, info: VideoInfo, hevc: boolean): boolean {
  const mp4 = file.type === 'video/mp4' || (!file.type && /\.mp4$/i.test(file.name));
  const webm = file.type === 'video/webm' || (!file.type && /\.webm$/i.test(file.name));
  if (!(mp4 || webm) || hevc || file.size > MAX_OUT_BYTES) return false;
  const fit = fitVideoSize(info.width, info.height);
  return fit.width === Math.round(info.width / 2) * 2 && fit.height === Math.round(info.height / 2) * 2;
}

/* ------------------------------------------------------------------ browser pipeline */
type Step = (fraction: number, text: string) => void;

function timeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

function once(el: HTMLElement, ok: string, fail = 'error'): Promise<void> {
  return new Promise((resolve, reject) => {
    el.addEventListener(ok, () => resolve(), { once: true });
    el.addEventListener(fail, () => reject(new Error(VIDEO_HELP)), { once: true });
  });
}

async function openVideo(url: string): Promise<{ video: HTMLVideoElement; info: VideoInfo }> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  await timeout(once(video, 'loadeddata'), 20_000, VIDEO_HELP);
  let duration = video.duration;
  if (!Number.isFinite(duration)) {
    // Some recordings (e.g. WebM) report no length until the end is requested.
    video.currentTime = 1e9;
    await timeout(once(video, 'timeupdate'), 10_000, VIDEO_HELP);
    duration = video.duration;
    video.currentTime = 0;
  }
  if (!Number.isFinite(duration) || !video.videoWidth || !video.videoHeight) throw new Error(VIDEO_HELP);
  return { video, info: { width: video.videoWidth, height: video.videoHeight, duration } };
}

async function capturePoster(video: HTMLVideoElement, info: VideoInfo, name: string) {
  const at = Math.min(1, info.duration * 0.1);
  if (at > 0) {
    video.currentTime = at;
    await timeout(once(video, 'seeked'), 10_000, VIDEO_HELP);
  }
  const canvas = document.createElement('canvas');
  canvas.width = info.width;
  canvas.height = info.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image processing is not available in this browser.');
  ctx.drawImage(video, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the video thumbnail.'))), 'image/jpeg', 0.92),
  );
  return processImage(new File([blob], `${name}.jpg`, { type: 'image/jpeg' }));
}

function pickRecorderType(): { mime: 'video/mp4' | 'video/webm'; type: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const options: [string, 'video/mp4' | 'video/webm'][] = [
    ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4'],
    ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'],
    ['video/mp4', 'video/mp4'],
    ['video/webm;codecs=vp9,opus', 'video/webm'],
    ['video/webm;codecs=vp8,opus', 'video/webm'],
    ['video/webm', 'video/webm'],
  ];
  const hit = options.find(([t]) => MediaRecorder.isTypeSupported(t));
  return hit ? { type: hit[0], mime: hit[1] } : null;
}

/** Real-time re-encode (plays the clip once while recording a scaled copy). Keep the tab visible. */
async function transcode(video: HTMLVideoElement, info: VideoInfo, onStep: Step) {
  const rec = pickRecorderType();
  const canvas = document.createElement('canvas') as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream };
  if (!rec || !canvas.captureStream) throw new Error(`Compression is not available in this browser. ${VIDEO_HELP}`);
  const size = fitVideoSize(info.width, info.height);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d')!;
  const stream = canvas.captureStream(30);

  // Audio goes to the recorder only (never to the speakers).
  let audioCtx: AudioContext | null = null;
  try {
    audioCtx = new AudioContext();
    const dest = audioCtx.createMediaStreamDestination();
    audioCtx.createMediaElementSource(video).connect(dest);
    dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    video.muted = false;
  } catch {
    audioCtx = null;
  }

  const recorder = new MediaRecorder(stream, { mimeType: rec.type, videoBitsPerSecond: targetVideoBitrate(info.duration), audioBitsPerSecond: AUDIO_BPS });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));

  let raf = 0;
  const draw = () => {
    ctx.drawImage(video, 0, 0, size.width, size.height);
    onStep(Math.min(1, video.currentTime / info.duration), 'Compressing (keep this tab open)…');
    raf = requestAnimationFrame(draw);
  };

  try {
    await audioCtx?.resume().catch(() => undefined);
    video.currentTime = 0;
    recorder.start(1000);
    await video.play();
    draw();
    await timeout(once(video, 'ended'), info.duration * 2000 + 20_000, 'Compression took too long. Try a shorter or smaller video.');
  } finally {
    cancelAnimationFrame(raf);
    if (recorder.state !== 'inactive') recorder.stop();
    video.pause();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    await audioCtx?.close().catch(() => undefined);
  }
  const blob = new Blob(chunks, { type: rec.mime });
  return { blob, mime: rec.mime, ext: rec.mime === 'video/mp4' ? ('mp4' as const) : ('webm' as const), size };
}

/**
 * Validates, probes, captures a poster and (when needed) compresses a video to browser-compatible
 * MP4/WebM, at most 1080p, 60 seconds and 25 MB.
 */
export async function processVideo(file: File, onStep: Step): Promise<ProcessedVideo> {
  const problem = validateVideoFile(file);
  if (problem) throw new Error(problem);

  const url = URL.createObjectURL(file);
  try {
    onStep(0, 'Reading video…');
    const { video, info } = await openVideo(url);
    if (info.duration > MAX_SECONDS + DURATION_TOLERANCE) throw new Error(tooLongMessage(info.duration));

    onStep(0.05, 'Creating thumbnail…');
    const poster = await capturePoster(video, info, file.name.replace(/\.[^.]+$/, '') || 'video');

    const maybeMp4 = file.size <= MAX_OUT_BYTES && (file.type === 'video/mp4' || /\.mp4$/i.test(file.name));
    const hevc = maybeMp4 ? containsHevc(new Uint8Array(await file.arrayBuffer())) : false;

    if (canStoreAsIs(file, info, hevc)) {
      const webm = file.type === 'video/webm' || /\.webm$/i.test(file.name);
      return {
        video: file,
        ext: webm ? 'webm' : 'mp4',
        mime: webm ? 'video/webm' : 'video/mp4',
        width: info.width,
        height: info.height,
        durationSeconds: Math.round(info.duration * 100) / 100,
        poster,
        compressed: false,
      };
    }

    const out = await transcode(video, info, (f, text) => onStep(0.1 + f * 0.9, text));
    if (out.blob.size === 0) throw new Error(`Compression produced no output. ${VIDEO_HELP}`);
    if (out.blob.size > MAX_OUT_BYTES) {
      throw new Error(`Even after compression this video is ${(out.blob.size / 1048576).toFixed(0)} MB (limit 25 MB). Trim it to a shorter clip and try again.`);
    }
    return {
      video: out.blob,
      ext: out.ext,
      mime: out.mime,
      width: out.size.width,
      height: out.size.height,
      durationSeconds: Math.round(info.duration * 100) / 100,
      poster,
      compressed: true,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
