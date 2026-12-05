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

// Lightbox. One gallery card = one artwork = one or more slides (photos and videos). Videos are always silent.
interface LbSlide {
  kind: 'image' | 'video';
  full: string;
  video: string;
}
const box = document.querySelector<HTMLDialogElement>('#lightbox')!;
const boxImg = box.querySelector<HTMLImageElement>('.lb-stage img')!;
const boxVideo = box.querySelector<HTMLVideoElement>('.lb-stage video')!;
const boxCtrl = box.querySelector<HTMLElement>('.lb-vctrl')!;
const boxPlay = box.querySelector<HTMLButtonElement>('.lb-play')!;
const boxTitle = box.querySelector<HTMLElement>('.lb-title')!;
const boxDots = box.querySelector<HTMLElement>('.lb-dots')!;
const boxHint = box.querySelector<HTMLElement>('.lb-hint')!;
const pieceList = () => [...document.querySelectorAll<HTMLButtonElement>('[data-piece]')];
let pieces = pieceList();
let index = 0; // artwork
let slideIndex = 0; // attachment within the artwork
let slides: LbSlide[] = [];
let lastFocus: HTMLElement | null = null;

function slidesOf(piece: HTMLButtonElement): LbSlide[] {
  try {
    const parsed = JSON.parse(piece.dataset.media ?? '') as LbSlide[];
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {
    /* single-media card */
  }
  return [{ kind: piece.dataset.video ? 'video' : 'image', full: piece.dataset.full!, video: piece.dataset.video ?? '' }];
}

function renderSlide(animate: boolean) {
  const slide = slides[slideIndex];
  const swap = () => {
    boxVideo.pause();
    boxVideo.removeAttribute('src');
    boxVideo.hidden = slide.kind !== 'video' || !slide.video;
    boxImg.hidden = !boxVideo.hidden;
    boxCtrl.hidden = boxVideo.hidden;
    if (!boxVideo.hidden) {
      boxVideo.poster = slide.full;
      boxVideo.src = slide.video;
      boxVideo.muted = true; // artwork videos are always silent
      void boxVideo.play().catch(() => undefined);
    } else {
      boxImg.src = slide.full;
    }
    boxImg.alt = pieces[index].dataset.alt ?? '';
    boxImg.classList.remove('is-swapping');
  };
  if (animate) {
    boxImg.classList.add('is-swapping');
    setTimeout(swap, 180);
  } else {
    swap();
  }
  boxDots.hidden = slides.length < 2;
  boxDots.replaceChildren(
    ...slides.map((_, i) => {
      const dot = document.createElement('i');
      if (i === slideIndex) dot.className = 'is-on';
      return dot;
    }),
  );
  boxHint.textContent = slides.length > 1 ? 'Swipe for more' : 'Swipe to browse';
  // Only photos of the same artwork are warmed; further videos load when reached.
  for (const n of [slideIndex + 1, slideIndex - 1]) {
    const next = slides[(n + slides.length) % slides.length];
    if (next && next.kind === 'image' && slides.length > 1) new Image().src = next.full;
  }
}

function show(next: number, animate = true) {
  index = (next + pieces.length) % pieces.length;
  const piece = pieces[index];
  slides = slidesOf(piece);
  slideIndex = Math.min(Number(piece.dataset.start ?? 0) || 0, slides.length - 1);
  boxTitle.textContent = piece.dataset.title ?? '';
  renderSlide(animate);
}

/** Within an artwork with several attachments, navigation moves between them; otherwise between artworks. */
function step(dir: 1 | -1) {
  if (slides.length > 1) {
    slideIndex = (slideIndex + dir + slides.length) % slides.length;
    renderSlide(true);
  } else {
    show(index + dir);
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
box.querySelector('.lb-prev')!.addEventListener('click', () => step(-1));
box.querySelector('.lb-next')!.addEventListener('click', () => step(1));
box.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') step(1);
  if (e.key === 'ArrowLeft') step(-1);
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
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
});
