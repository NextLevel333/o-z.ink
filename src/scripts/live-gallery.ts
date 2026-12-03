// Live gallery: renders only what the database's public view returns.
// On any failure nothing is shown (never a static or cached fallback).
const grid = document.querySelector<HTMLElement>('#work-grid');

interface Row {
  id: string;
  title: string;
  alt_text: string | null;
  position: number;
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
    const res = await fetch(`${base}/rest/v1/public_artworks?select=id,title,alt_text,position&order=position.asc`, {
      headers: { apikey: key },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(String(res.status));
    let rows = (await res.json()) as Row[];
    if (!Array.isArray(rows)) throw new Error('bad payload');
    // Images live in a private bucket. Storage policy only signs published artwork, so unpublished
    // work can never receive a new URL. Links expire after SIGN_SECONDS (see docs/ADMIN.md).
    const paths = rows.flatMap((r) => SIZES.map((w) => `${r.id}/${w}.webp`));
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
    rows = rows.filter((r) => img(r.id, 800) && img(r.id, 1200));
    el.replaceChildren(
      ...rows.map((r, i) => {
        const alt = r.alt_text || `${r.title}, custom tattoo artwork by O-Z.INK`;
        const a = document.createElement('article');
        a.className = 'piece reveal is-in';
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.piece = '';
        b.dataset.full = img(r.id, 1200);
        b.dataset.title = r.title;
        b.dataset.alt = alt;
        b.setAttribute('aria-label', `View ${r.title} full screen`);
        const wrap = document.createElement('div');
        wrap.className = 'piece-img';
        const im = document.createElement('img');
        im.src = img(r.id, 800);
        im.srcset = SIZES.filter((w) => img(r.id, w)).map((w) => `${img(r.id, w)} ${w}w`).join(', ');
        im.sizes = '(max-width: 760px) 83vw, 42vw';
        im.width = 800;
        im.height = 1000;
        im.alt = alt;
        im.loading = i < 2 ? 'eager' : 'lazy';
        im.decoding = 'async';
        wrap.append(im);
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
    const count = document.querySelector('#work .section-head .eyebrow');
    if (count) count.innerHTML = `${rows.length} pieces <b>※</b> tap to view`;
    if (rows[0] && hero) {
      const hi = hero.querySelector('img')!;
      hi.src = img(rows[0].id, 800);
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
