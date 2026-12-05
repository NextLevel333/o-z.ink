// Live gallery: renders only what the database's public views return.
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

interface MediaRow {
  id: string;
  artwork_id: string;
  kind: 'image' | 'video';
  video_ext: 'mp4' | 'webm' | null;
  autoplay: boolean;
  position: number;
  is_cover: boolean;
  prefix: string;
}

interface Settings {
  phrase?: string;
  main_version?: number | null;
}

interface Slide {
  kind: 'image' | 'video';
  prefix: string;
  ext: 'mp4' | 'webm' | null;
  autoplay: boolean;
  cover: boolean;
}

const SIZES = [480, 800, 1200];
const SIGN_SECONDS = 3600;
const DEFAULT_PHRASE = 'Custom tattoos built to outlast trends.';
const BRAND = 'O.Z.INK';
const STACK_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><rect x="7.5" y="3.5" width="13" height="13" rx="1"/><path d="M4.5 7.5v12a1 1 0 0 0 1 1h12"/></svg>';

if (grid?.dataset.live === 'true') void load(grid);

async function load(el: HTMLElement) {
  const base = el.dataset.supabaseUrl!.replace(/\/$/, '');
  const key = el.dataset.supabaseKey!;
  const status = document.querySelector<HTMLElement>('#work-status');
  const hero = document.querySelector<HTMLElement>('#hero-art');
  const get = (path: string) => fetch(`${base}/rest/v1/${path}`, { headers: { apikey: key }, cache: 'no-store' });

  // Phrase and Main image come from site settings. Before the database migration the columns do not exist: use defaults.
  const settingsP: Promise<Settings | null> = get('public_site_settings?select=phrase,main_version')
    .then(async (r) => (r.ok ? (((await r.json()) as Settings[])[0] ?? null) : null))
    .catch(() => null);
  // Bio is read on its own so it works whether or not the latest migration has been applied.
  const bioP: Promise<string | null> = get('public_site_settings?select=bio')
    .then(async (r) => (r.ok ? (((await r.json()) as { bio?: string }[])[0]?.bio ?? null) : null))
    .catch(() => null);
  async function showBio() {
    const el = document.querySelector<HTMLElement>('#artist-bio');
    if (!el) return;
    const text = ((await bioP) ?? '').trim();
    // *phrase* renders as emphasis; everything else is plain text.
    el.replaceChildren(...text.split(/\*([^*]+)\*/).map((part, i) => {
      if (i % 2 === 0) return document.createTextNode(part);
      const em = document.createElement('em');
      em.textContent = part;
      return em;
    }));
    el.hidden = !text;
  }
  void showBio();
  const mediaP: Promise<MediaRow[]> = get('public_artwork_media?select=id,artwork_id,kind,video_ext,autoplay,position,is_cover,prefix&order=position.asc')
    .then(async (r) => (r.ok ? ((await r.json()) as MediaRow[]) : []))
    .catch(() => []);

  const sign = async (paths: string[]) => {
    const urls = new Map<string, string>();
    if (!paths.length) return urls;
    // Images live in a private bucket. Storage policy only signs published artwork (and the Main image), so
    // unpublished work can never receive a new URL. Links expire after SIGN_SECONDS (see docs/ADMIN.md).
    const res = await fetch(`${base}/storage/v1/object/sign/artwork`, {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresIn: SIGN_SECONDS, paths }),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(String(res.status));
    const signed = (await res.json()) as { path?: string; signedURL?: string | null; error?: string | null }[];
    for (const s of signed) if (s.path && s.signedURL && !s.error) urls.set(s.path, `${base}/storage/v1${s.signedURL}`);
    return urls;
  };
  // Variants are never upscaled, so small sources (e.g. a 720px-wide portrait video) have no 800/1200 file.
  const pickFrom = (urls: Map<string, string>, prefix: string, ...order: number[]) =>
    order.map((w) => urls.get(`${prefix}${w}.webp`)).find(Boolean) ?? '';
  const srcsetFrom = (urls: Map<string, string>, prefix: string) =>
    SIZES.filter((w) => urls.get(`${prefix}${w}.webp`)).map((w) => `${urls.get(`${prefix}${w}.webp`)} ${w}w`).join(', ');

  async function showPhrase() {
    const phrase = document.querySelector<HTMLElement>('#hero-tag');
    if (!phrase) return;
    const s = await settingsP;
    const text = typeof s?.phrase === 'string' ? s.phrase.trim() : DEFAULT_PHRASE;
    phrase.textContent = text;
    phrase.hidden = !text;
  }

  async function showHero(fallback: { src: string; srcset: string } | null) {
    if (!hero) return;
    const s = await settingsP;
    let pick = fallback;
    if (s && s.main_version != null) {
      try {
        const main = await sign(SIZES.map((w) => `site/main/${w}.webp`));
        // ?v= busts any cached copy when the Main image is replaced.
        const bust = (u: string) => `${u}${u.includes('?') ? '&' : '?'}v=${s.main_version}`;
        const src = pickFrom(main, 'site/main/', 800, 1200, 480);
        if (src) pick = { src: bust(src), srcset: srcsetFrom(main, 'site/main/').replace(/(\S+)(?= \d+w)/g, bust) };
      } catch {
        /* keep the fallback */
      }
    }
    if (!pick) return;
    const hi = hero.querySelector('img')!;
    hi.src = pick.src;
    hi.srcset = pick.srcset;
    hi.alt = `${BRAND} tattoo artwork`;
    hero.hidden = false;
  }

  try {
    const query = (select: string) => get(`public_artworks?select=${select}&order=position.asc`);
    // Falls back to photos only until the video migration has been applied to the database.
    let res = await query('id,title,alt_text,position,kind,video_ext,autoplay');
    if (res.status === 400) res = await query('id,title,alt_text,position');
    if (!res.ok) throw new Error(String(res.status));
    let rows = (await res.json()) as Row[];
    if (!Array.isArray(rows)) throw new Error('bad payload');
    const media = await mediaP;

    // An artwork is a collection of slides. Artwork without media rows is a single legacy slide on its original files.
    const slidesOf = (r: Row): Slide[] => {
      const own = media.filter((m) => m.artwork_id === r.id).sort((a, b) => a.position - b.position);
      if (!own.length) {
        const video = r.kind === 'video' && (r.video_ext === 'mp4' || r.video_ext === 'webm');
        return [{ kind: video ? 'video' : 'image', prefix: `${r.id}/`, ext: video ? r.video_ext! : null, autoplay: r.autoplay !== false, cover: true }];
      }
      return own.map((m) => ({
        kind: m.kind === 'video' && (m.video_ext === 'mp4' || m.video_ext === 'webm') ? 'video' : 'image',
        prefix: m.prefix,
        ext: m.kind === 'video' ? m.video_ext : null,
        autoplay: m.autoplay !== false,
        cover: m.is_cover,
      }));
    };
    const slideMap = new Map(rows.map((r) => [r.id, slidesOf(r)]));
    const paths = [...slideMap.values()].flat().flatMap((m) => [...SIZES.map((w) => `${m.prefix}${w}.webp`), ...(m.kind === 'video' ? [`${m.prefix}video.${m.ext}`] : [])]);
    const urls = await sign(paths);
    const poster = (m: Slide) => pickFrom(urls, m.prefix, 800, 1200, 480);
    const full = (m: Slide) => pickFrom(urls, m.prefix, 1200, 800, 480);
    const videoOf = (m: Slide) => (m.kind === 'video' ? urls.get(`${m.prefix}video.${m.ext}`) ?? '' : '');
    const playable = (m: Slide) => Boolean(poster(m)) && (m.kind === 'image' || Boolean(videoOf(m)));

    const pieces = rows
      .map((r) => ({ r, slides: slideMap.get(r.id)!.filter(playable) }))
      .filter((p) => p.slides.length > 0);
    el.replaceChildren(
      ...pieces.map(({ r, slides }, i) => {
        const cover = slides.find((m) => m.cover) ?? slides[0];
        const alt = r.alt_text || `${r.title}, custom tattoo artwork by ${BRAND}`;
        const a = document.createElement('article');
        a.className = 'piece reveal is-in';
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.piece = '';
        b.dataset.full = full(cover);
        b.dataset.title = r.title;
        b.dataset.alt = alt;
        b.dataset.media = JSON.stringify(slides.map((m) => ({ kind: m.kind, full: full(m), video: videoOf(m) })));
        b.dataset.start = String(slides.indexOf(cover));
        if (cover.kind === 'video') {
          b.dataset.kind = 'video';
          b.dataset.video = videoOf(cover);
        }
        b.setAttribute('aria-label', `View ${r.title} full screen${slides.length > 1 ? ` (${slides.length} photos and videos)` : ''}`);
        const wrap = document.createElement('div');
        wrap.className = 'piece-img';
        const im = document.createElement('img');
        im.src = poster(cover);
        im.srcset = srcsetFrom(urls, cover.prefix);
        im.sizes = '(max-width: 760px) 83vw, 42vw';
        im.width = 800;
        im.height = 1000;
        im.alt = alt;
        im.loading = i < 2 ? 'eager' : 'lazy';
        im.decoding = 'async';
        wrap.append(im);
        if (cover.kind === 'video') {
          // Lazy: no src (and preload none) until the autoplay controller or the lightbox needs it.
          const v = document.createElement('video');
          v.dataset.galleryVideo = '';
          v.dataset.src = videoOf(cover);
          v.dataset.autoplay = cover.autoplay ? 'true' : 'false';
          v.muted = true;
          v.loop = true;
          v.playsInline = true;
          v.preload = 'none';
          v.tabIndex = -1;
          v.setAttribute('aria-hidden', 'true');
          v.poster = poster(cover);
          const badge = document.createElement('span');
          badge.className = 'piece-badge';
          badge.textContent = '▶ video';
          wrap.append(v, badge);
        }
        if (slides.length > 1) {
          const stack = document.createElement('span');
          stack.className = 'piece-stack';
          stack.title = 'Multiple photos and videos';
          stack.innerHTML = STACK_ICON;
          wrap.append(stack);
        }
        const cap = document.createElement('div');
        cap.className = 'piece-cap';
        const h = document.createElement('h3');
        h.textContent = r.title;
        cap.append(h);
        b.append(wrap, cap);
        a.append(b);
        return a;
      }),
    );
    document.dispatchEvent(new CustomEvent('gallery:rendered'));
    rows = pieces.map((p) => p.r);
    const first = pieces[0];
    const firstCover = first ? (first.slides.find((m) => m.cover) ?? first.slides[0]) : null;
    await showHero(firstCover ? { src: poster(firstCover), srcset: srcsetFrom(urls, firstCover.prefix) } : null);
    await showPhrase();
    if (!rows.length && status) {
      status.textContent = 'New work is coming soon.';
      status.hidden = false;
    }
  } catch {
    el.replaceChildren();
    await showHero(null);
    await showPhrase();
    if (status) status.hidden = false;
  }
}
