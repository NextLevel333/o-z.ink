// Cinematic gallery autoplay: muted, looping, inline; at most two at once; nothing loads until needed.
import { selectPlaying } from '../lib/autoplay';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const saveData = () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);

const ratios = new Map<HTMLVideoElement, number>();
let lightboxOpen = false;

const blocked = () => reduced.matches || saveData() || document.hidden || lightboxOpen;

function setPlaying(video: HTMLVideoElement, on: boolean) {
  if (on) {
    if (!video.src && video.dataset.src) video.src = video.dataset.src; // first use: no preloading before this
    void video.play().catch(() => undefined); // autoplay restrictions: stay on the poster
  } else if (!video.paused) {
    video.pause();
  }
}

function evaluate() {
  const videos = [...ratios.keys()];
  if (blocked()) {
    videos.forEach((v) => setPlaying(v, false));
    return;
  }
  const order = [...document.querySelectorAll<HTMLVideoElement>('video[data-gallery-video]')];
  const want = selectPlaying(
    videos.map((v) => ({ item: v, ratio: ratios.get(v) ?? 0, playing: !v.paused, order: order.indexOf(v) })),
  );
  videos.forEach((v) => setPlaying(v, want.has(v)));
}

const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) ratios.set(e.target as HTMLVideoElement, e.isIntersecting ? e.intersectionRatio : 0);
    evaluate();
  },
  { threshold: [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1] },
);

function bind(video: HTMLVideoElement) {
  if (video.dataset.bound) return;
  video.dataset.bound = '1';
  const frame = video.closest('.piece-img');
  video.addEventListener('playing', () => frame?.classList.add('is-playing'));
  video.addEventListener('error', () => {
    frame?.classList.remove('is-playing'); // e.g. an expired link: fall back to the poster
    video.removeAttribute('src');
    video.dataset.src = ''; // do not retry
  });
  if (video.dataset.autoplay === 'true') {
    ratios.set(video, 0);
    io.observe(video);
  }
}

const scan = () => document.querySelectorAll<HTMLVideoElement>('video[data-gallery-video]').forEach(bind);

document.addEventListener('gallery:rendered', scan);
document.addEventListener('visibilitychange', evaluate);
document.addEventListener('lightbox:state', (e) => {
  lightboxOpen = (e as CustomEvent<{ open: boolean }>).detail.open;
  evaluate();
});
reduced.addEventListener('change', evaluate);
scan();
