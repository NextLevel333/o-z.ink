// Live gallery: renders only what the database's public view returns.
// On any failure nothing is shown (never a static or cached fallback).
const grid = document.querySelector<HTMLElement>('#work-grid');

interface Row {
  id: string;
  title: string;
  alt_text: string | null;
  position: number;
  kind?: 'image' | 'video';
  video_ext?: 'mp4' | 'webm' | null;
  autoplay?: boolean;
}

const SIZES = [480, 800, 1200];
const SIGN_SECONDS = 3600;

if (grid?.dataset.live === 'true') void load(grid);

async function load(el: HTMLElement) {
  const base = el.dataset.supabaseUrl!.replace(/\/$/, '');
  const key = el.dataset.supabaseKey!;
  const status = document.querySelector<HTMLElement>('#work-status');
  const hero = document.querySelector<HTMLElement>('#hero-art');
  try {
    const query = (select: string) =>
      fetch(`${base}/rest/v1/public_artworks?select=${select}&order=position.asc`, { headers: { apikey: key }, cache: 'no-store' });
    // Falls back to photos only until the video migration has been applied to the database.
    let res = await query('id,title,alt_text,position,kind,video_ext,autoplay');
    if (res.status === 400) res = await query('id,title,alt_text,position');
    if (!res.ok) throw new Error(String(res.status));
    let rows = (await res.json()) as Row[];
    if (!Array.isArray(rows)) throw new Error('bad payload');
    // Images live in a private bucket. Storage policy only signs published artwork, so unpublished
    // work can never receive a new URL. Links expire after SIGN_SECONDS (see docs/ADMIN.md).
    const isVideo = (r: Row) => r.kind === 'video' && (r.video_ext === 'mp4' || r.video_ext === 'webm');
    const paths = rows.flatMap((r) => [...SIZES.map((w) => `${r.id}/${w}.webp`), ...(isVideo(r) ? [`${r.id}/video.${r.video_ext}`] : [])]);
    const urls = new Map<string, string>();
    if (paths.length) {
      const sign = await fetch(`${base}/storage/v1/object/sign/artwork`, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn: SIGN_SECONDS, paths }),
        cache: 'no-store',
      });
      if (!sign.ok) throw new Error(String(sign.status));
      const signed = (await sign.json()) as { path?: string; signedURL?: string | null; error?: string | null }[];
      for (const s of signed) if (s.path && s.signedURL && !s.error) urls.set(s.path, `${base}/storage/v1${s.signedURL}`);
    }
    const img = (id: string, w: number) => urls.get(`${id}/${w}.webp`) ?? '';
    const videoSrc = (r: Row) => urls.get(`${r.id}/video.${r.video_ext}`) ?? '';
    // Variants are never upscaled, so small sources (e.g. a 720px-wide portrait video) have no 800/1200 file.
    const pick = (id: string, ...order: number[]) => order.map((w) => img(id, w)).find(Boolean) ?? '';
    const mid = (id: string) => pick(id, 800, 1200, 480);
    const full = (id: string) => pick(id, 1200, 800, 480);
    rows = rows.filter((r) => mid(r.id) && (!isVideo(r) || videoSrc(r)));
    el.replaceChildren(
      ...rows.map((r, i) => {
        const alt = r.alt_text || `${r.title}, custom tattoo artwork by O-Z.INK`;
        const a = document.createElement('article');
        a.className = 'piece reveal is-in';
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.piece = '';
        b.dataset.full = full(r.id);
        b.dataset.title = r.title;
        b.dataset.alt = alt;
        if (isVideo(r)) {
          b.dataset.kind = 'video';
          b.dataset.video = videoSrc(r);
        }
        b.setAttribute('aria-label', `View ${r.title} full screen`);
        const wrap = document.createElement('div');
        wrap.className = 'piece-img';
        const im = document.createElement('img');
        im.src = mid(r.id);
        im.srcset = SIZES.filter((w) => img(r.id, w)).map((w) => `${img(r.id, w)} ${w}w`).join(', ');
        im.sizes = '(max-width: 760px) 83vw, 42vw';
        im.width = 800;
        im.height = 1000;
        im.alt = alt;
        im.loading = i < 2 ? 'eager' : 'lazy';
        im.decoding = 'async';
        wrap.append(im);
        if (isVideo(r)) {
          // Lazy: no src (and preload none) until the autoplay controller or the lightbox needs it.
          const v = document.createElement('video');
          v.dataset.galleryVideo = '';
          v.dataset.src = videoSrc(r);
          v.dataset.autoplay = r.autoplay === false ? 'false' : 'true';
          v.muted = true;
          v.loop = true;
          v.playsInline = true;
          v.preload = 'none';
          v.tabIndex = -1;
          v.setAttribute('aria-hidden', 'true');
          v.poster = mid(r.id);
          const badge = document.createElement('span');
          badge.className = 'piece-badge';
          badge.textContent = '▶ video';
          wrap.append(v, badge);
        }
        const cap = document.createElement('div');
        cap.className = 'piece-cap';
        const h = document.createElement('h3');
        h.textContent = r.title;
        const n = document.createElement('span');
        n.textContent = String(i + 1).padStart(2, '0');
        cap.append(h, n);
        b.append(wrap, cap);
        a.append(b);
        return a;
      }),
    );
    document.dispatchEvent(new CustomEvent('gallery:rendered'));
    const count = document.querySelector('#work .section-head .eyebrow');
    if (count) count.innerHTML = `${rows.length} pieces <b>※</b> tap to view`;
    if (rows[0] && hero) {
      const hi = hero.querySelector('img')!;
      hi.src = mid(rows[0].id);
      hi.srcset = SIZES.filter((w) => img(rows[0].id, w)).map((w) => `${img(rows[0].id, w)} ${w}w`).join(', ');
      hi.alt = rows[0].alt_text || `${rows[0].title}, custom tattoo artwork by O-Z.INK`;
      hero.querySelector('figcaption')!.textContent = `01 — ${rows[0].title}`;
      hero.hidden = false;
    }
    if (!rows.length && status) {
      status.textContent = 'New work is coming soon.';
      status.hidden = false;
    }
  } catch {
    el.replaceChildren();
    hero?.setAttribute('hidden', '');
    if (status) status.hidden = false;
  }
}
