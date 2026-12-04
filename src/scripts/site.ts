const header = document.querySelector<HTMLElement>('.site-header')!;
const nav = document.querySelector<HTMLElement>('#site-nav')!;
const menuBtn = document.querySelector<HTMLButtonElement>('.menu-btn')!;

// Header background once the page scrolls.
const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 40);
onScroll();
window.addEventListener('scroll', onScroll, { passive: true });

// Mobile menu.
function setMenu(open: boolean) {
  nav.classList.toggle('is-open', open);
  menuBtn.setAttribute('aria-expanded', String(open));
  menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  document.body.classList.toggle('is-locked', open);
}
menuBtn.addEventListener('click', () => setMenu(!nav.classList.contains('is-open')));
nav.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('a')) setMenu(false);
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && nav.classList.contains('is-open')) {
    setMenu(false);
    menuBtn.focus();
  }
});

// Reveal on scroll.
const reveals = document.querySelectorAll<HTMLElement>('.reveal');
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
  );
  reveals.forEach((el) => io.observe(el));
} else {
  reveals.forEach((el) => el.classList.add('is-in'));
}

// Lightbox.
const box = document.querySelector<HTMLDialogElement>('#lightbox')!;
const boxImg = box.querySelector<HTMLImageElement>('.lb-stage img')!;
const boxVideo = box.querySelector<HTMLVideoElement>('.lb-stage video')!;
const boxCtrl = box.querySelector<HTMLElement>('.lb-vctrl')!;
const boxPlay = box.querySelector<HTMLButtonElement>('.lb-play')!;
const boxTitle = box.querySelector<HTMLElement>('.lb-title')!;
const boxCount = box.querySelector<HTMLElement>('.lb-count')!;
const pieceList = () => [...document.querySelectorAll<HTMLButtonElement>('[data-piece]')];
let pieces = pieceList();
let index = 0;
let lastFocus: HTMLElement | null = null;

function show(next: number, animate = true) {
  index = (next + pieces.length) % pieces.length;
  const piece = pieces[index];
  const swap = () => {
    const src = piece.dataset.video;
    boxVideo.pause();
    boxVideo.removeAttribute('src');
    boxVideo.hidden = !src;
    boxImg.hidden = Boolean(src);
    boxCtrl.hidden = !src;
    if (src) {
      boxVideo.poster = piece.dataset.full!;
      boxVideo.src = src;
      boxVideo.muted = true; // artwork videos are always silent
      void boxVideo.play().catch(() => undefined);
    } else {
      boxImg.src = piece.dataset.full!;
    }
    boxImg.alt = piece.dataset.alt ?? '';
    boxTitle.textContent = piece.dataset.title ?? '';
    boxCount.textContent = `${String(index + 1).padStart(2, '0')} / ${String(pieces.length).padStart(2, '0')}`;
    boxImg.classList.remove('is-swapping');
  };
  if (animate) {
    boxImg.classList.add('is-swapping');
    setTimeout(swap, 180);
  } else {
    swap();
  }
  // Warm the neighbours so swiping feels instant.
  for (const n of [index + 1, index - 1]) {
    const p = pieces[(n + pieces.length) % pieces.length];
    if (!p.dataset.video) new Image().src = p.dataset.full!;
  }
}

boxVideo.addEventListener('play', () => { boxPlay.textContent = '❚❚'; boxPlay.setAttribute('aria-label', 'Pause video'); });
boxVideo.addEventListener('pause', () => { boxPlay.textContent = '▶'; boxPlay.setAttribute('aria-label', 'Play video'); });
boxPlay.addEventListener('click', () => void (boxVideo.paused ? boxVideo.play().catch(() => undefined) : boxVideo.pause()));
box.querySelector('.lb-full')!.addEventListener('click', () => {
  const v = boxVideo as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
  if (v.requestFullscreen) void v.requestFullscreen().catch(() => undefined);
  else v.webkitEnterFullscreen?.(); // iOS Safari
});

function open(i: number, from: HTMLElement) {
  lastFocus = from;
  show(i, false);
  box.showModal();
  document.dispatchEvent(new CustomEvent('lightbox:state', { detail: { open: true } }));
  document.body.classList.add('is-locked');
}
function close() {
  box.close();
}
box.addEventListener('close', () => {
  boxVideo.pause();
  boxVideo.removeAttribute('src');
  document.dispatchEvent(new CustomEvent('lightbox:state', { detail: { open: false } }));
  document.body.classList.remove('is-locked');
  lastFocus?.focus({ preventScroll: true });
});

// Delegated so live-rendered pieces work too.
document.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-piece]');
  if (!btn) return;
  pieces = pieceList();
  open(pieces.indexOf(btn), btn);
});
box.querySelector('.lb-close')!.addEventListener('click', close);
box.querySelector('.lb-prev')!.addEventListener('click', () => show(index - 1));
box.querySelector('.lb-next')!.addEventListener('click', () => show(index + 1));
box.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') show(index + 1);
  if (e.key === 'ArrowLeft') show(index - 1);
});

// Click on the empty backdrop area closes; swipe left/right navigates.
const stage = box.querySelector<HTMLElement>('.lb-stage')!;
stage.addEventListener('click', (e) => {
  if (e.target === stage) close();
});
let startX = 0;
let startY = 0;
stage.addEventListener('pointerdown', (e) => {
  startX = e.clientX;
  startY = e.clientY;
});
stage.addEventListener('pointerup', (e) => {
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1));
});
