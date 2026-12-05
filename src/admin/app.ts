import { ACCEPT, HEIC_HELP, processImage, validateFile } from './image';
import { VIDEO_ACCEPT, VIDEO_HELP, isVideoFile, processVideo } from './video';
import { isPlausibleSupabaseKey } from './auth-errors';
import { LEGACY_COUNT } from './legacy-import';
import { STATUS_LABEL, type AdminArtwork, type ArtworkPatch, type AdminStore, type AuthState, type MainImage, type MediaInput, type SessionInfo, type SiteSettings, type Status } from './types';

const root = document.getElementById('admin-root') as HTMLElement;
const SITE = '/';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const $ = <T extends HTMLElement>(sel: string, scope: ParentNode = document) => scope.querySelector<T>(sel);
const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');

type View = 'overview' | 'library' | 'upload' | 'site';
type Filter = 'all' | Status;
const VIEWS: View[] = ['overview', 'library', 'upload', 'site'];
const NAV: [View, string, string][] = [
  ['overview', '◐', 'Overview'],
  ['library', '▦', 'Artwork'],
  ['upload', '↑', 'Upload'],
  ['site', '✎', 'Site info'],
];

interface Job {
  id: number;
  name: string;
  state: 'queued' | 'working' | 'done' | 'error';
  pct: number;
  text: string;
  artId?: string;
}

let store: AdminStore;
let session: SessionInfo;
let artworks: AdminArtwork[] = [];
let settings: SiteSettings | null = null;
let view: View = 'overview';
let query = '';
let filter: Filter = 'all';
let jobs: Job[] = [];
let jobSeq = 0;
let working = false;
let main: MainImage | null = null;
let combine = false;
let replaceTarget: { artId: string; mediaId: string } | null = null;

/* ------------------------------------------------------------------ boot */
async function start() {
  const url = import.meta.env.PUBLIC_SUPABASE_URL as string | undefined;
  const key = import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string | undefined;
  if (url && key && !isPlausibleSupabaseKey(key)) {
    root.innerHTML = `<div class="auth"><div class="auth-card"><p class="eyebrow">o.z.ink admin</p><h1>Invalid <em>configuration</em></h1>
      <p class="hint">This build contains a malformed Supabase key. Rebuild with the full PUBLIC_SUPABASE_ANON_KEY.</p></div></div>`;
    return;
  }
  if (url && key) {
    store = (await import('./supabase-store')).createSupabaseStore(url, key);
  } else if (import.meta.env.PUBLIC_ADMIN_DEMO === 'true') {
    store = (await import('./mock-store')).createMockStore();
  } else {
    root.innerHTML = `<div class="auth"><div class="auth-card"><p class="eyebrow">o.z.ink admin</p><h1>Not <em>configured</em></h1>
      <p class="hint">This build has no backend connection. Set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY (see docs/ADMIN.md).</p></div></div>`;
    return;
  }
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  window.addEventListener('hashchange', () => session && route());
  await refreshAuth();
}

async function refreshAuth() {
  root.innerHTML = '<p class="loading">Loading…</p>';
  let state: AuthState;
  try {
    state = await store.authState();
  } catch (e) {
    return renderAuth({ state: 'signed-out' }, msg(e));
  }
  if (state.state === 'ready') {
    session = state.session;
    try {
      await loadData();
    } catch (e) {
      return renderAuth({ state: 'no-access' }, msg(e));
    }
    return route();
  }
  await renderAuth(state);
}

async function loadData() {
  [artworks, settings] = await Promise.all([store.listArtworks(), store.getSettings()]);
  main = await store.getMain().catch(() => null);
  // First run after the upgrade: the Main slot starts as the image the website currently shows on the landing page.
  if (main && !main.set && store.initMain) main = (await store.initMain().catch(() => null)) ?? main;
}

function mainSlotHtml(): string {
  const ready = store.mainEnabled;
  return `<section class="panel main-slot" id="main-slot" aria-labelledby="main-title">
    <div class="main-prev">${main?.url ? `<img src="${esc(main.url)}" alt="Current Main image" id="main-img">` : '<span class="hint">No Main image yet</span>'}</div>
    <div class="main-info">
      <p class="eyebrow">Landing page</p><h2 id="main-title">Main</h2>
      <p class="hint">${
        ready
          ? 'The big image on your home page. It is separate from the gallery: reordering or unpublishing artwork never changes it.'
          : 'Not enabled on the database yet. Run supabase/migrations/20261205000000_multi_media_main_phrase.sql in the Supabase SQL Editor (see docs/ADMIN.md).'
      }</p>
      <div class="actions" style="margin:0"><button class="btn primary" type="button" data-act="pick-main" ${ready ? '' : 'disabled'}>${main?.set ? 'Replace Main image' : 'Upload Main image'}</button></div>
      <input type="file" id="file-main" accept="${ACCEPT}" hidden>
      <p class="hint" id="main-status" role="status" aria-live="polite"></p>
    </div></section>`;
}

/* ------------------------------------------------------------------ auth screens */
const demoBar = () =>
  store.mode === 'demo'
    ? `<div class="demo-bar" role="note">Demo mode · mock data and no real security · nothing here changes the website${
        session ? '<button type="button" data-act="demo-reset">Reset demo</button>' : ''
      }</div>`
    : '';

const card = (inner: string) =>
  `${demoBar()}<main class="auth"><div class="auth-card"><div class="mark">o.z.ink</div>${inner}</div></main>`;

async function renderAuth(s: AuthState, error = '') {
  const err = `<p class="form-error" role="alert" id="form-error">${esc(error)}</p>`;
  if (s.state === 'signed-out') {
    root.innerHTML =
      store.mode === 'demo'
        ? card(`<h1>Admin <em>dashboard</em></h1>
            <p class="hint">Preview the dashboard with mock data. Nothing here is real sign-in or storage.</p>
            <div class="role-pick"><button class="btn primary" data-act="demo-login" type="button">Enter demo</button></div>`)
        : card(`<h1>Sign <em>in</em></h1>
            <form data-form="signin" class="form" style="gap:1rem">
              <label class="field"><span>Email</span><input type="email" name="email" autocomplete="username" required></label>
              <label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
              ${err}
              <button class="btn primary" type="submit">Continue</button>
            </form>
            <p class="hint">Private. You will be asked for a two-factor code next.</p>`);
  } else if (s.state === 'needs-mfa-enroll') {
    root.innerHTML = card('<p class="loading">Preparing two-factor setup…</p>');
    try {
      const { qrSvg, secret } = await store.mfaEnroll();
      root.innerHTML = card(`<h1>Set up <em>two-factor</em></h1>
        <p class="hint">Scan this code with an authenticator app (Google Authenticator, 1Password, Authy), then enter the 6-digit code.</p>
        <img class="qr" src="${esc(qrSvg)}" alt="Two-factor setup QR code" width="176" height="176">
        <p class="hint">Can't scan? Enter this key manually:</p><p class="secret">${esc(secret)}</p>
        <form data-form="mfa" class="form" style="gap:1rem">
          <label class="field"><span>6-digit code</span><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
          ${err}<button class="btn primary" type="submit">Verify and continue</button></form>`);
    } catch (e) {
      root.innerHTML = card(`<h1>Two-factor <em>setup</em></h1><p class="form-error" role="alert">${esc(msg(e))}</p><button class="btn" data-act="signout" type="button">Sign out</button>`);
    }
  } else if (s.state === 'needs-mfa-verify') {
    root.innerHTML = card(`<h1>Two-factor <em>code</em></h1>
      <form data-form="mfa" class="form" style="gap:1rem">
        <label class="field"><span>6-digit code from your authenticator app</span><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
        ${err}<button class="btn primary" type="submit">Verify</button></form>
        <button class="btn quiet" data-act="signout" type="button">Sign out</button>`);
  } else if (s.state === 'no-access') {
    root.innerHTML = card(`<h1>No <em>access</em></h1><p class="hint">${esc(error) || 'This account is not the authorized administrator.'}</p><button class="btn" data-act="signout" type="button">Sign out</button>`);
  }
  $<HTMLInputElement>('input:not([type=hidden])', root)?.focus();
}

/* ------------------------------------------------------------------ shell + views */
function route() {
  const h = location.hash.replace(/^#\/?/, '') as View;
  view = VIEWS.includes(h) ? h : 'overview';
  renderShell();
}

const counts = () => {
  const c = { draft: 0, published: 0, hidden: 0, archived: 0 };
  for (const a of artworks) c[a.status]++;
  return c;
};

function renderShell() {
  const nav = NAV.map(
    ([v, ico, label]) =>
      `<a href="#/${v}" ${v === view ? 'aria-current="page"' : ''}><span class="ico" aria-hidden="true">${ico}</span>${label}</a>`,
  ).join('');
  root.innerHTML = `${demoBar()}
    <div class="shell">
      <aside class="side"><div class="mark">o.z.ink</div>
        <nav class="nav" aria-label="Dashboard">${nav}</nav>
        <div class="side-foot">
          <span>${esc(session.email)}</span>
          <a href="${SITE}" target="_blank" rel="noopener">View website ↗</a>
          <button class="btn quiet" data-act="signout" type="button">Sign out</button>
        </div>
      </aside>
      <div>
        <header class="topbar"><div class="mark">o.z.ink</div>
          <span><a href="${SITE}" target="_blank" rel="noopener" class="hint">Site ↗</a> <button class="btn quiet" data-act="signout" type="button" style="min-height:36px;padding:0 .5rem">Sign out</button></span></header>
        <main class="main" id="main" tabindex="-1">${renderView()}</main>
      </div>
    </div>
    <div class="toast-zone" id="toasts" aria-live="polite"></div>`;
  if (view === 'library') renderList();
  if (view === 'upload') renderQueue();
}

function renderView(): string {
  if (view === 'overview') return overviewHtml();
  if (view === 'library') return libraryHtml();
  if (view === 'upload') return uploadHtml();
  return siteHtml();
}

/** Offered on a fresh library, or to finish an interrupted import. Never offered again once the work is imported. */
function importPanelHtml(): string {
  if (!store.importLegacy) return '';
  const imported = artworks.filter((a) => a.legacyId);
  if (imported.length && !imported.some((a) => a.status === 'draft')) return '';
  return `<div class="panel" id="import-panel"><h2>Import your <em>existing artwork</em></h2>
    <p class="hint">Bring the ${LEGACY_COUNT} pieces from the current website into the dashboard. They are published right away in their current order, and the original files are not changed. Safe to run more than once.</p>
    <div><button class="btn primary" type="button" data-act="import-legacy">Import ${LEGACY_COUNT} artworks</button></div>
    <p class="hint" id="import-status" role="status" aria-live="polite"></p></div>`;
}

function overviewHtml() {
  const c = counts();
  const stat = (label: string, n: number, f: Filter) =>
    `<button class="stat" type="button" data-act="goto-filter" data-filter="${f}"><span class="eyebrow">${label}</span><strong>${n}</strong></button>`;
  const recent = [...artworks]
    .filter((a) => a.status !== 'archived')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
    .map(
      (a) => `<button type="button" data-act="open" data-id="${esc(a.id)}"><img src="${esc(a.thumbUrl)}" alt="" loading="lazy"><span>${esc(a.title || 'Untitled')}</span>
        <span class="badge ${a.status}">${STATUS_LABEL[a.status]}</span></button>`,
    )
    .join('');
  return `<div class="page-head"><p class="eyebrow">Welcome back</p><h1>Your <em>studio</em></h1>
    <p class="hint">${store.mode === 'demo' ? 'Demo data: nothing you do here reaches the real website.' : 'Published changes appear on the website right away.'}</p></div>
    <div class="stats">${stat('Published', c.published, 'published')}${stat('Drafts', c.draft, 'draft')}${stat('Hidden', c.hidden, 'hidden')}${stat('Archived', c.archived, 'archived')}</div>
    <div class="actions">
      <a class="btn primary" href="#/upload">Upload artwork</a>
      <a class="btn" href="#/library">Reorder gallery</a>
      <button class="btn" type="button" data-act="gallery-preview">Preview gallery</button>
      <a class="btn" href="#/site">Edit biography</a>
    </div>
    ${importPanelHtml()}
    ${c.draft ? `<div class="panel"><h2>Waiting to <em>publish</em></h2><p class="hint">${c.draft} draft${c.draft === 1 ? '' : 's'} not yet visible to visitors.</p><div><button class="btn" type="button" data-act="goto-filter" data-filter="draft">Review drafts</button></div></div>` : ''}
    <div class="panel"><h2>Recently <em>changed</em></h2><div class="recent">${recent || '<p class="hint">No artwork yet.</p>'}</div></div>`;
}

function libraryHtml() {
  const c = counts();
  const chip = (f: Filter, label: string, n: number) =>
    `<button class="chip" type="button" data-act="filter" data-filter="${f}" aria-pressed="${filter === f}">${label} ${n}</button>`;
  return `<div class="page-head"><p class="eyebrow">Gallery order = website order</p><h1>Artwork <em>library</em></h1></div>
    ${libraryTopHtml()}
    <div class="toolbar">
      <label class="field"><span class="sr-only">Search artwork</span><input type="search" id="search" placeholder="Search by title" value="${esc(query)}" autocomplete="off"></label>
      <div class="chips" role="group" aria-label="Filter by status">
        ${chip('all', 'All', artworks.length - c.archived)}${chip('published', 'Published', c.published)}${chip('draft', 'Draft', c.draft)}${chip('hidden', 'Hidden', c.hidden)}${chip('archived', 'Archived', c.archived)}
      </div>
      <p class="hint" id="order-hint"></p>
    </div>
    <ul class="list" id="list"></ul>`;
}

const libraryTopHtml = () => `${mainSlotHtml()}<p class="eyebrow" style="margin:0 0 .6rem">Gallery artwork (numbered)</p>`;

const reorderable = () => filter === 'all' && !query.trim();

function visibleArtworks() {
  const q = query.trim().toLowerCase();
  return artworks
    .filter((a) => (filter === 'all' ? a.status !== 'archived' : a.status === filter))
    .filter((a) => !q || a.title.toLowerCase().includes(q));
}

function renderList() {
  const list = $('#list');
  if (!list) return;
  const items = visibleArtworks();
  const drag = reorderable();
  const hint = $('#order-hint');
  if (hint) {
    hint.textContent = drag
      ? 'Drag the ⠿ handle, or use the ↑ ↓ buttons, to change the order on the website.'
      : filter === 'all' && !query.trim()
        ? ''
        : 'Clear the search and show "All" to change the order.';
  }
  if (!items.length) {
    list.innerHTML = `<li class="empty">${query ? 'No artwork matches that search.' : 'Nothing here yet.'}</li>`;
    return;
  }
  list.innerHTML = items
    .map((a, i) => {
      const id = esc(a.id);
      const title = esc(a.title || 'Untitled');
      return `<li class="row${drag ? '' : ' plain'}" data-id="${id}">
        ${drag ? '<span class="handle" data-handle aria-hidden="true" title="Drag to reorder">⠿</span>' : ''}
        <button class="open" type="button" data-act="open" data-id="${id}" aria-label="Edit ${title}">
          <img class="thumb" src="${esc(a.thumbUrl)}" alt="" loading="lazy" decoding="async">
          <span class="meta"><b>${drag ? `<span class="num">${String(i + 1).padStart(2, '0')}</span> ` : ''}${title}</b><span class="line">${a.media.length > 1 ? `<span class="kind" title="Several photos and videos">▤ ${a.media.length}</span>` : ''}<span class="badge ${a.status}">${STATUS_LABEL[a.status]}</span>${a.kind === 'video' ? '<span class="kind" title="Video">▶ Video</span>' : ''}${a.featured ? '<span class="star" title="Featured">★ Featured</span>' : ''}</span></span>
        </button>
        ${drag ? `<span class="ctl"><button class="icon-btn" type="button" data-act="up" data-id="${id}" aria-label="Move ${title} up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="icon-btn" type="button" data-act="down" data-id="${id}" aria-label="Move ${title} down" ${i === items.length - 1 ? 'disabled' : ''}>↓</button></span>` : ''}
      </li>`;
    })
    .join('');
}

function uploadHtml() {
  return `<div class="page-head"><p class="eyebrow">New artwork</p><h1>Upload <em>photos &amp; videos</em></h1>
    <p class="hint">Photos are resized, compressed and stripped of location data automatically. Videos (up to 60 seconds) are checked, given a thumbnail and compressed to 1080p / 25 MB when needed. New uploads start as drafts, so nothing goes live until you publish.</p></div>
    <div class="drop" id="drop">
      <p>Drop photos or videos here, or:</p>
      <div class="actions" style="margin:0;justify-content:center">
        <button class="btn primary" type="button" data-act="pick-lib">Choose photos or videos</button>
        <button class="btn" type="button" data-act="pick-cam">Take a photo</button>
        <button class="btn" type="button" data-act="pick-vid">Record a video</button>
      </div>
      <p class="hint">Photos: JPEG, PNG, WebP or HEIC, up to 30 MB · Videos: MP4, MOV or WebM, up to 60 seconds · several at once is fine</p>
      <input type="file" id="file-lib" accept="${ACCEPT},${VIDEO_ACCEPT}" multiple hidden>
      <input type="file" id="file-cam" accept="image/*" capture="environment" hidden>
      <input type="file" id="file-vid" accept="video/*" capture="environment" hidden>
    </div>
    <label class="check" style="margin-top:1rem"><input type="checkbox" id="combine" ${combine ? 'checked' : ''}> Put all selected files into one artwork (one gallery card with several photos and videos)</label>
    <details class="panel" style="margin-top:1.2rem"><summary>Photo not uploading? iPhone HEIC help</summary><p class="hint" style="margin-top:.6rem">${esc(HEIC_HELP)}</p></details>
    <details class="panel" style="margin-top:.8rem"><summary>Video not uploading? Format help</summary><p class="hint" style="margin-top:.6rem">${esc(VIDEO_HELP)} Compression happens in your browser while the clip plays once, so keep this tab open and in front until it finishes.</p></details>
    <ul class="queue" id="queue" aria-live="polite"></ul>`;
}

function renderQueue() {
  const q = $('#queue');
  if (!q) return;
  q.innerHTML = jobs
    .map(
      (j) => `<li class="job ${j.state === 'error' ? 'err' : ''}" data-job="${j.id}">
      <div class="top"><span>${esc(j.name)}</span><span>${j.state === 'done' ? '✓ Draft saved' : j.state === 'error' ? 'Failed' : j.state === 'queued' ? 'Waiting' : `${j.pct}%`}</span></div>
      <div class="bar" role="progressbar" aria-valuenow="${j.pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${j.pct}%"></i></div>
      <div class="msg">${esc(j.text)}${j.artId ? ` <button class="btn quiet" type="button" data-act="open" data-id="${esc(j.artId)}" style="min-height:32px;padding:0 .4rem">Edit details</button>` : ''}</div></li>`,
    )
    .join('');
}

function siteHtml() {
  const s = settings!;
  return `<div class="page-head"><p class="eyebrow">Biography &amp; booking</p><h1>Site <em>information</em></h1></div>
    <form class="form" data-form="site">
      <label class="field"><span>Main Page Phrase</span><input type="text" name="phrase" value="${esc(s.phrase)}" maxlength="200" placeholder="e.g. Custom tattoos built to outlast trends." ${store.mainEnabled ? '' : 'disabled'}>
        <small class="hint">Shown under the location on your home page. Promotions, a short quote or any phrase. Leave empty to hide it. ${store.mainEnabled ? '' : 'Requires the latest database migration (docs/ADMIN.md).'}</small></label>
      <label class="field"><span>Artist biography</span><textarea name="bio" rows="6" maxlength="4000" >${esc(s.bio)}</textarea>
        <small class="hint">Wrap a phrase in *asterisks* to show it in violet italics.</small></label>
      <div class="two">
        <label class="field"><span>Private contact email (not shown on the website)</span><input type="email" name="email" value="${esc(s.email)}" maxlength="200"></label>
        <label class="field"><span>Location</span><input type="text" name="location" value="${esc(s.location)}" maxlength="120"></label>
      </div>
      <label class="field"><span>Booking message</span><textarea name="bookingNote" rows="3" maxlength="1000">${esc(s.bookingNote)}</textarea></label>
      <label class="field"><span>Instagram handle</span><input type="text" name="instagram" value="${esc(s.instagram)}" maxlength="120" placeholder="@yourname"></label>
      <p class="form-error" role="alert" id="form-error"></p>
      <div><button class="btn primary" type="submit">Save changes</button></div>
    </form>`;
}

/* ------------------------------------------------------------------ dialogs */
function dialog(html: string, label: string): HTMLDialogElement {
  let d = $<HTMLDialogElement>('#dlg');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'dlg';
    document.body.append(d);
    d.addEventListener('close', () => (d!.innerHTML = ''));
  }
  d.setAttribute('aria-label', label);
  d.innerHTML = html;
  if (!d.open) d.showModal();
  return d;
}
const closeDialog = () => $<HTMLDialogElement>('#dlg')?.close();

function confirmBox(title: string, text: string, action: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.setAttribute('aria-label', title);
    d.innerHTML = `<div class="dlg"><h2>${esc(title)}</h2><p class="hint">${esc(text)}</p>
      <div class="dlg-actions"><button class="btn" value="no" type="button" data-x="no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" type="button" data-x="yes">${esc(action)}</button></div></div>`;
    document.body.append(d);
    d.addEventListener('click', (e) => {
      const x = (e.target as HTMLElement).closest<HTMLElement>('[data-x]');
      if (x) d.close(x.dataset.x);
    });
    d.addEventListener('close', () => {
      resolve(d.returnValue === 'yes');
      d.remove();
    });
    d.showModal();
  });
}

function mediaStripHtml(a: AdminArtwork): string {
  const id = esc(a.id);
  const many = a.media.length > 1;
  const locked = a.status === 'archived' || !store.mediaEnabled;
  return a.media
    .map((m, i) => {
      const mid = esc(m.id);
      const btn = (act: string, label: string, extra = '', disabled = locked) =>
        `<button class="btn quiet" type="button" data-act="${act}" data-id="${id}" data-mid="${mid}" ${disabled ? 'disabled' : ''} ${extra}>${label}</button>`;
      return `<li class="mitem" data-mid="${mid}">
        <button class="mthumb" type="button" data-act="media-preview" data-id="${id}" data-mid="${mid}" aria-label="Preview attachment ${i + 1}"><img src="${esc(m.thumbUrl)}" alt="" loading="lazy"></button>
        <span class="mmeta"><b>${i + 1}.</b> ${m.kind === 'video' ? '▶ Video' : 'Photo'}${m.isCover ? ' · ★ Cover' : ''}</span>
        <span class="mctl">
          ${btn('media-left', '←', `aria-label="Move earlier"`, locked || i === 0)}${btn('media-right', '→', `aria-label="Move later"`, locked || i === a.media.length - 1)}
          ${many && !m.isCover ? btn('media-cover', 'Make cover') : ''}
          ${btn('media-replace', 'Replace')}
          ${btn('media-remove', 'Remove', '', locked || !many)}
        </span></li>`;
    })
    .join('');
}

async function toInput(file: File, onText: (text: string) => void): Promise<MediaInput> {
  if (isVideoFile(file)) {
    if (!store.videoEnabled) throw new Error('Video support is not enabled on the database yet. Run supabase/migrations/20261204000000_video_support.sql (see docs/ADMIN.md).');
    return { video: await processVideo(file, (_fraction, text) => onText(text)) };
  }
  const problem = validateFile(file);
  if (problem) throw new Error(problem);
  return { image: await processImage(file, (done, total) => onText(`Optimizing ${done} of ${total}…`)) };
}

async function refreshArtwork(artId: string) {
  artworks = await store.listArtworks();
  const a = artworks.find((x) => x.id === artId);
  const strip = $('#media-strip');
  if (a && strip) strip.innerHTML = mediaStripHtml(a);
  const pic = $<HTMLImageElement>('#ed-pic');
  if (a && pic) pic.src = a.thumbUrl;
  if (view === 'library') renderList();
}

async function attach(artId: string, files: File[]) {
  const status = $('#media-status');
  const failures: string[] = [];
  let added = 0;
  for (const [i, f] of files.entries()) {
    const label = `${i + 1} of ${files.length}: ${f.name || 'file'}`;
    try {
      const input = await toInput(f, (t) => status && (status.textContent = `${label} · ${t}`));
      await store.addMedia(artId, input, (fraction) => status && (status.textContent = `${label} · Uploading ${Math.round(fraction * 100)}%`));
      added++;
    } catch (e) {
      failures.push(`${f.name || 'file'}: ${msg(e)}`);
    }
  }
  await refreshArtwork(artId).catch(() => undefined);
  if (status) status.textContent = failures.join(' · ');
  if (added) toast(`Added ${added} attachment${added === 1 ? '' : 's'}`);
  if (failures.length) toast(failures[0], 'error');
}

async function mediaOp(artId: string, fn: () => Promise<void>, done: string) {
  await guarded(async () => {
    await fn();
    await refreshArtwork(artId);
    toast(done);
  });
}

async function openMediaPreview(artId: string, mediaId: string) {
  const a = artworks.find((x) => x.id === artId);
  const m = a?.media.find((x) => x.id === mediaId);
  if (!a || !m) return;
  const urls = await store.mediaUrl(artId, mediaId, 1200).catch(() => ({ image: '', video: '' }));
  dialog(
    `<div class="dlg"><div class="dlg-head"><div><p class="eyebrow">Private preview</p><h2>${esc(a.title || 'Untitled')}</h2></div><button class="icon-btn" type="button" data-act="close-dlg" aria-label="Close">✕</button></div>
      <div class="preview-stage">${urls.video ? `<video controls muted loop playsinline preload="metadata" poster="${esc(urls.image || m.thumbUrl)}" src="${esc(urls.video)}"></video>` : `<img src="${esc(urls.image || m.thumbUrl)}" alt="">`}</div></div>`,
    `Preview of ${a.title}`,
  );
}

async function openEditor(id: string) {
  const a = artworks.find((x) => x.id === id);
  if (!a) return;
  const archived = a.status === 'archived';
  const d = dialog(
    `<form class="dlg" data-form="edit" data-id="${esc(a.id)}">
      <div class="dlg-head"><div><p class="eyebrow">Edit artwork</p><h2>${esc(a.title || 'Untitled')}</h2></div><button class="icon-btn" type="button" data-act="close-dlg" aria-label="Close">✕</button></div>
      <div class="editor">
        ${a.kind === 'video' ? `<video class="pic" id="ed-video" controls muted loop playsinline preload="none" poster="${esc(a.thumbUrl)}"></video>` : `<img class="pic" id="ed-pic" src="${esc(a.thumbUrl)}" alt="">`}
        <div class="fields">
          <label class="field"><span>Title</span><input type="text" name="title" maxlength="120" value="${esc(a.title)}"  required></label>
          <label class="field"><span>Description</span><textarea name="description" rows="3" maxlength="2000" >${esc(a.description)}</textarea></label>
          <label class="field"><span>Image description for screen readers</span><input type="text" name="alt" maxlength="300" value="${esc(a.alt)}" placeholder="e.g. Black and grey forearm sleeve with geometric lines" ></label>
          <div><span class="field-label">Visibility</span>
            <div class="seg" role="radiogroup" aria-label="Visibility">
              ${(['draft', 'published', 'hidden'] as const)
                .map((s) => `<label><input type="radio" name="status" value="${s}" ${a.status === s ? 'checked' : ''} ${archived ? 'disabled' : ''}>${STATUS_LABEL[s]}</label>`)
                .join('')}
            </div>
            <p class="hint" style="margin-top:.4rem">${archived ? 'Archived work is off the website. Restore it to make changes.' : 'Draft and Hidden are private. Only Published appears on the website.'}</p>
          </div>
          ${a.kind === 'video' ? `<label class="check"><input type="checkbox" name="autoplay" ${a.autoplay === false ? '' : 'checked'}> Autoplay silently on the website when visible (visitors with reduced motion never autoplay)</label>` : ''}
          <label class="check"><input type="checkbox" name="featured" ${a.featured ? 'checked' : ''} ${archived ? 'disabled' : ''}> Feature on the homepage (published work only)</label>
          <p class="form-error" role="alert" id="form-error"></p>
        </div>
      </div>
      <div class="media-section">
        <span class="field-label">Photos &amp; videos <small class="hint">· one gallery card, swipeable on the website</small></span>
        <ul class="media-strip" id="media-strip">${mediaStripHtml(a)}</ul>
        <div class="actions" style="margin:.6rem 0 0">
          <button class="btn" type="button" data-act="media-add" data-id="${esc(a.id)}" ${archived || !store.mediaEnabled ? 'disabled' : ''}>Add photos or videos</button>
        </div>
        <input type="file" id="file-add" data-id="${esc(a.id)}" accept="${ACCEPT},${VIDEO_ACCEPT}" multiple hidden>
        <input type="file" id="file-replace" accept="${ACCEPT},${VIDEO_ACCEPT}" hidden>
        <p class="hint" id="media-status" role="status" aria-live="polite">${store.mediaEnabled ? '' : 'Several photos and videos per artwork need the latest database migration (docs/ADMIN.md).'}</p>
      </div>
      <div class="dlg-actions">
        <div>
          <button class="btn" type="button" data-act="preview" data-id="${esc(a.id)}">Preview</button>
          ${archived ? `<button class="btn" type="button" data-act="restore" data-id="${esc(a.id)}">Restore as draft</button>` : `<button class="btn danger" type="button" data-act="archive" data-id="${esc(a.id)}">Archive</button>`}
          ${archived ? `<button class="btn danger" type="button" data-act="delete" data-id="${esc(a.id)}">Delete forever</button>` : ''}
        </div>
        <div><button class="btn quiet" type="button" data-act="close-dlg">Cancel</button><button class="btn primary" type="submit">Save</button></div>
      </div>
    </form>`,
    `Edit ${a.title || 'artwork'}`,
  );
  if (a.kind === 'video') {
    store
      .videoUrl(id)
      .then((u) => {
        const v = $<HTMLVideoElement>('#ed-video', d);
        if (v && u) v.src = u;
      })
      .catch(() => undefined);
  }
  store
    .imageUrl(id, 800)
    .then((u) => {
      const pic = $<HTMLImageElement>('#ed-pic', d);
      if (pic && u) pic.src = u;
      const v = $<HTMLVideoElement>('#ed-video', d);
      if (v && u) v.poster = u;
    })
    .catch(() => undefined);
}

async function openPreview(id: string) {
  const a = artworks.find((x) => x.id === id);
  if (!a) return;
  const url = await store.imageUrl(id, 1200).catch(() => a.thumbUrl);
  const videoSrc = a.kind === 'video' ? await store.videoUrl(id).catch(() => '') : '';
  dialog(
    `<div class="dlg"><div class="dlg-head"><div><p class="eyebrow">Private preview</p><h2>${esc(a.title || 'Untitled')}</h2></div><button class="icon-btn" type="button" data-act="close-dlg" aria-label="Close">✕</button></div>
      <p class="private-note">Only you can see this · current status: ${STATUS_LABEL[a.status]}${a.status === 'published' ? ' · visitors see this ' + (a.kind === 'video' ? 'video' : 'image') : ' · not visible to visitors'}</p>
      <div class="preview-stage">${videoSrc ? `<video controls muted loop playsinline preload="metadata" poster="${esc(url || a.thumbUrl)}" src="${esc(videoSrc)}"></video>` : `<img src="${esc(url || a.thumbUrl)}" alt="${esc(a.alt || a.title)}">`}</div>
      ${a.description ? `<p class="hint">${esc(a.description)}</p>` : ''}</div>`,
    `Preview of ${a.title}`,
  );
}

function openGalleryPreview(withDrafts = false) {
  const items = artworks
    .filter((a) => a.status === 'published' || (withDrafts && (a.status === 'draft' || a.status === 'hidden')))
    .sort((a, b) => a.position - b.position);
  dialog(
    `<div class="dlg"><div class="dlg-head"><div><p class="eyebrow">Private preview</p><h2>Gallery <em>order</em></h2></div><button class="icon-btn" type="button" data-act="close-dlg" aria-label="Close">✕</button></div>
      <label class="check"><input type="checkbox" id="with-drafts" ${withDrafts ? 'checked' : ''}> Also show drafts and hidden work (faded, not public)</label>
      <div class="gallery-preview">${items
        .map(
          (a, i) => `<figure class="${a.status === 'published' ? '' : 'is-draft'}"><img src="${esc(a.thumbUrl)}" alt=""><figcaption>${String(i + 1).padStart(2, '0')} · ${esc(a.title || 'Untitled')}${a.status === 'published' ? '' : ` (${STATUS_LABEL[a.status]})`}</figcaption></figure>`,
        )
        .join('') || '<p class="hint">Nothing is published yet.</p>'}</div></div>`,
    'Gallery preview',
  );
}

/* ------------------------------------------------------------------ actions */
function toast(text: string, kind: 'ok' | 'error' = 'ok') {
  const zone = $('#toasts');
  if (!zone) return;
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  zone.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 7000 : 3500);
}

async function reload(keepView = true) {
  artworks = await store.listArtworks();
  if (keepView) {
    if (view === 'library') renderList();
    else if (view === 'overview') $('#main')!.innerHTML = overviewHtml();
  }
}

async function guarded(fn: () => Promise<void>, errorTarget?: HTMLElement | null) {
  try {
    await fn();
  } catch (e) {
    if (errorTarget) errorTarget.textContent = msg(e);
    else toast(msg(e), 'error');
  }
}

async function move(id: string, dir: -1 | 1) {
  const ids = artworks.filter((a) => a.status !== 'archived').sort((a, b) => a.position - b.position).map((a) => a.id);
  const i = ids.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  await commitOrder(ids, id, `Moved to position ${j + 1} of ${ids.length}`);
}

async function commitOrder(ids: string[], focusId?: string, note = 'Order saved') {
  const previous = artworks;
  const order = new Map(ids.map((id, i) => [id, i + 1]));
  const archivedOffset = ids.length;
  artworks = artworks
    .map((a) => ({ ...a, position: order.get(a.id) ?? archivedOffset + a.position }))
    .sort((a, b) => a.position - b.position);
  renderList();
  if (focusId) {
    const sel = (act: string) => $<HTMLButtonElement>(`[data-act="${act}"][data-id="${CSS.escape(focusId)}"]`);
    const target = sel('up')?.disabled ? sel('down') : sel('up');
    (target?.disabled ? sel('down') : target)?.focus();
  }
  try {
    await store.reorder(ids);
    toast(note);
  } catch (e) {
    artworks = previous;
    renderList();
    toast(msg(e), 'error');
  }
}

/* drag-and-drop reorder (pointer events: works with mouse, pen and touch) */
function startDrag(e: PointerEvent, handle: HTMLElement) {
  const row = handle.closest<HTMLElement>('.row');
  const list = row?.parentElement;
  if (!row || !list) return;
  e.preventDefault();
  handle.setPointerCapture(e.pointerId);
  row.classList.add('dragging');
  const startY = e.clientY;
  const startScroll = window.scrollY;
  const others = () => [...list.children].filter((c): c is HTMLElement => c !== row && c instanceof HTMLElement);
  let before: HTMLElement | null = null;

  const mark = () => {
    others().forEach((o) => o.classList.remove('drop-before', 'drop-after'));
    if (before) before.classList.add('drop-before');
    else others().at(-1)?.classList.add('drop-after');
  };
  const onMove = (ev: PointerEvent) => {
    row.style.transform = `translateY(${ev.clientY - startY + (window.scrollY - startScroll)}px)`;
    before = others().find((o) => ev.clientY < o.getBoundingClientRect().top + o.getBoundingClientRect().height / 2) ?? null;
    mark();
    if (ev.clientY < 90) window.scrollBy(0, -14);
    else if (ev.clientY > window.innerHeight - 90) window.scrollBy(0, 14);
  };
  const finish = (commit: boolean) => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onCancel);
    row.classList.remove('dragging');
    row.style.transform = '';
    others().forEach((o) => o.classList.remove('drop-before', 'drop-after'));
    if (!commit) return;
    const ids = others().map((o) => o.dataset.id!);
    const at = before ? ids.indexOf(before.dataset.id!) : ids.length;
    ids.splice(at, 0, row.dataset.id!);
    const current = visibleArtworks().map((a) => a.id);
    if (ids.join() !== current.join()) void commitOrder(ids, undefined, 'Order saved');
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onCancel);
}

document.addEventListener('pointerdown', (e) => {
  const h = (e.target as HTMLElement).closest<HTMLElement>('[data-handle]');
  if (h) startDrag(e, h);
});

async function uploadMain(file: File) {
  const status = $('#main-status');
  const set = (text: string) => status && (status.textContent = text);
  try {
    if (isVideoFile(file)) throw new Error('The Main image must be a photo.');
    const problem = validateFile(file);
    if (problem) throw new Error(problem);
    set('Optimizing…');
    const image = await processImage(file, (done, total) => set(`Optimizing ${done} of ${total}…`));
    set('Uploading…');
    main = await store.setMain(image);
    $('#main-slot')!.outerHTML = mainSlotHtml();
    toast('Main image updated');
  } catch (e) {
    set(msg(e));
    toast(msg(e), 'error');
  }
}

/* uploads */
function titleFromName(name: string) {
  const t = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return !t || /^(img|dsc|pxl|photo|image|screenshot)\b[\s\d]*$/i.test(t) ? 'Untitled' : t.slice(0, 120);
}

async function addFiles(files: File[]) {
  for (const f of files) jobs.push({ id: ++jobSeq, name: f.name || 'Upload', state: 'queued', pct: 0, text: '' });
  const mine = jobs.slice(-files.length);
  renderQueue();
  const group: { id?: string } | null = combine && files.length > 1 ? {} : null;
  pending.push(...files.map((f, i) => [mine[i], f, group] as [Job, File, { id?: string } | null]));
  if (working) return;
  working = true;
  while (pending.length) {
    const [job, file, grp] = pending.shift()!;
    job.state = 'working';
    job.text = 'Optimizing…';
    renderQueue();
    try {
      let art: AdminArtwork;
      if (grp?.id) {
        // Remaining files of a combined upload become further attachments of the first artwork.
        const input = await toInput(file, (text) => {
          job.text = text;
          renderQueue();
        });
        job.text = 'Uploading…';
        job.pct = 80;
        renderQueue();
        await store.addMedia(grp.id, input, (f) => {
          job.pct = 80 + Math.round(f * 20);
          renderQueue();
        });
        art = { id: grp.id } as AdminArtwork;
      } else if (isVideoFile(file)) {
        if (!store.videoEnabled) throw new Error('Video support is not enabled on the database yet. Run supabase/migrations/20261204000000_video_support.sql (see docs/ADMIN.md).');
        const video = await processVideo(file, (fraction, text) => {
          job.pct = Math.round(fraction * 60);
          job.text = text;
          renderQueue();
        });
        job.text = video.compressed ? 'Compressed. Uploading…' : 'Uploading…';
        art = await store.createVideoArtwork(titleFromName(file.name), video, (fraction) => {
          job.pct = 60 + Math.round(fraction * 40);
          renderQueue();
        });
      } else {
        const problem = validateFile(file);
        if (problem) throw new Error(problem);
        const image = await processImage(file, (done, total) => {
          job.pct = Math.round((done / total) * 70);
          renderQueue();
        });
        job.text = 'Uploading…';
        job.pct = 80;
        renderQueue();
        art = await store.createArtwork(titleFromName(file.name), image);
      }
      if (grp && !grp.id) grp.id = art.id;
      job.state = 'done';
      job.pct = 100;
      job.text = 'Saved as a draft. Add details, then publish when ready.';
      job.artId = art.id;
    } catch (e) {
      job.state = 'error';
      job.text = msg(e);
    }
    renderQueue();
  }
  working = false;
  await reload(false).catch(() => undefined);
}
const pending: [Job, File, { id?: string } | null][] = [];

/* ------------------------------------------------------------------ events */
async function onClick(e: MouseEvent) {
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!t) return;
  const id = t.dataset.id ?? '';
  switch (t.dataset.act) {
    case 'demo-login':
      await store.demoSignIn?.();
      return refreshAuth();
    case 'demo-reset':
      await store.demoReset?.();
      toast('Demo data reset');
      return refreshAuth();
    case 'signout':
      await store.signOut();
      return refreshAuth();
    case 'filter':
      filter = t.dataset.filter as Filter;
      $$('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === t)));
      return renderList();
    case 'goto-filter':
      filter = t.dataset.filter as Filter;
      query = '';
      if (location.hash === '#/library') return route();
      location.hash = '#/library';
      return;
    case 'open':
      return openEditor(id);
    case 'close-dlg':
      return closeDialog();
    case 'preview':
      return openPreview(id);
    case 'gallery-preview':
      return openGalleryPreview();
    case 'up':
      return move(id, -1);
    case 'down':
      return move(id, 1);
    case 'media-add':
      return $<HTMLInputElement>('#file-add')?.click();
    case 'media-preview':
      return openMediaPreview(id, t.dataset.mid ?? '');
    case 'media-replace':
      replaceTarget = { artId: id, mediaId: t.dataset.mid ?? '' };
      return $<HTMLInputElement>('#file-replace')?.click();
    case 'media-cover':
      return mediaOp(id, () => store.setCover(id, t.dataset.mid ?? ''), 'Cover updated');
    case 'media-left':
    case 'media-right': {
      const ids = artworks.find((x) => x.id === id)!.media.map((m) => m.id);
      const i = ids.indexOf(t.dataset.mid ?? '');
      const j = i + (t.dataset.act === 'media-left' ? -1 : 1);
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      return mediaOp(id, () => store.reorderMedia(id, ids), 'Order saved');
    }
    case 'media-remove':
      if (await confirmBox('Remove this attachment?', 'The photo or video is deleted from storage. The artwork keeps its other attachments.', 'Remove', true)) {
        await mediaOp(id, () => store.removeMedia(id, t.dataset.mid ?? ''), 'Removed');
      }
      return;
    case 'pick-main':
      return $<HTMLInputElement>('#file-main')?.click();
    case 'pick-lib':
      return $<HTMLInputElement>('#file-lib')?.click();
    case 'pick-cam':
      return $<HTMLInputElement>('#file-cam')?.click();
    case 'pick-vid':
      return $<HTMLInputElement>('#file-vid')?.click();
    case 'import-legacy':
      if (await confirmBox('Import existing artwork?', `${LEGACY_COUNT} pieces from the current website will be published immediately, in their current order.`, 'Import')) {
        const status = $('#import-status');
        t.setAttribute('disabled', '');
        await guarded(async () => {
          const r = await store.importLegacy!((done, total, title) => {
            if (status) status.textContent = title ? `Importing ${done + 1} of ${total}: ${title}…` : 'Finishing…';
          });
          await reload();
          toast(`Imported ${r.imported} artwork${r.imported === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} already present` : ''}.`);
        });
        await reload().catch(() => undefined);
      }
      return;
    case 'archive':
      if (await confirmBox('Archive this artwork?', 'It will be removed from the website immediately. You can restore it later as a draft.', 'Archive')) {
        await guarded(async () => {
          await store.archive(id);
          closeDialog();
          await reload();
          toast('Archived. You can restore it from the Archived filter.');
        });
      }
      return;
    case 'restore':
      return guarded(async () => {
        await store.restore(id);
        closeDialog();
        await reload();
        toast('Restored as a draft');
      });
    case 'delete':
      if (await confirmBox('Delete permanently?', 'This cannot be undone. The image files are removed from storage.', 'Delete forever', true)) {
        await guarded(async () => {
          await store.deletePermanently(id);
          closeDialog();
          await reload();
          toast('Deleted');
        });
      }
  }
}
const $$ = <T extends HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];

async function onSubmit(e: SubmitEvent) {
  const form = e.target as HTMLFormElement;
  const kind = form.dataset.form;
  if (!kind) return;
  e.preventDefault();
  const data = new FormData(form);
  const errEl = $('#form-error', form) ?? $('#form-error');
  if (errEl) errEl.textContent = '';
  const submit = $<HTMLButtonElement>('button[type=submit]', form);
  if (submit) submit.disabled = true;
  try {
    if (kind === 'signin') {
      await store.signIn(String(data.get('email')), String(data.get('password')));
      return await refreshAuth();
    }
    if (kind === 'mfa') {
      await store.mfaVerify(String(data.get('code')));
      return await refreshAuth();
    }
    if (kind === 'site') {
      const s = settings!;
      const next: SiteSettings = {
        bio: String(data.get('bio') ?? s.bio),
        email: String(data.get('email') ?? s.email),
        location: String(data.get('location') ?? s.location),
        bookingNote: String(data.get('bookingNote') ?? s.bookingNote),
        instagram: String(data.get('instagram') ?? s.instagram),
        phrase: String(data.get('phrase') ?? s.phrase),
      };
      await store.saveSettings(next);
      settings = next;
      toast('Saved');
    }
    if (kind === 'edit') {
      const id = form.dataset.id!;
      const a = artworks.find((x) => x.id === id)!;
      const title = String(data.get('title') ?? '').trim();
      const status = (data.get('status') as Status | null) ?? a.status;
      const featured = data.get('featured') === 'on';
      if (status === 'published' && !title) throw new Error('Add a title before publishing.');
      const patch: ArtworkPatch = { title, description: String(data.get('description') ?? ''), alt: String(data.get('alt') ?? '') };
      if (a.kind === 'video') patch.autoplay = data.get('autoplay') === 'on';
      const autoplayChanged = a.kind === 'video' && patch.autoplay !== (a.autoplay !== false);
      if (patch.title !== a.title || patch.description !== a.description || patch.alt !== a.alt || autoplayChanged) await store.updateArtwork(id, patch);
      if (a.status !== 'archived') {
        if (status !== a.status) await store.setStatus(id, status as Exclude<Status, 'archived'>);
        const wantFeatured = status === 'published' && featured;
        const wasFeatured = status === a.status ? a.featured : false;
        if (wantFeatured !== wasFeatured) await store.setFeatured(id, wantFeatured);
      }
      closeDialog();
      await reload();
      toast(status === 'published' && a.status !== 'published' ? 'Published' : 'Saved');
    }
  } catch (err) {
    if (errEl) errEl.textContent = msg(err);
    else toast(msg(err), 'error');
  } finally {
    if (submit && submit.isConnected) submit.disabled = false;
  }
}

function onInput(e: Event) {
  const t = e.target as HTMLInputElement;
  if (t.id === 'search') {
    query = t.value;
    renderList();
  }
}

function onChange(e: Event) {
  const t = e.target as HTMLInputElement;
  if (t.id === 'file-lib' || t.id === 'file-cam' || t.id === 'file-vid') {
    const files = [...(t.files ?? [])];
    t.value = '';
    if (files.length) void addFiles(files);
  }
  if (t.id === 'with-drafts') openGalleryPreview(t.checked);
  if (t.id === 'combine') combine = t.checked;
  if (t.id === 'file-add') {
    const files = [...(t.files ?? [])];
    t.value = '';
    if (files.length) void attach(t.dataset.id!, files);
  }
  if (t.id === 'file-replace' && replaceTarget) {
    const file = t.files?.[0];
    const target = replaceTarget;
    t.value = '';
    if (file) {
      const status = $('#media-status');
      void (async () => {
        try {
          const input = await toInput(file, (text) => status && (status.textContent = text));
          await mediaOp(target.artId, () => store.replaceMedia(target.artId, target.mediaId, input, (f) => status && (status.textContent = `Uploading ${Math.round(f * 100)}%`)), 'Replaced');
        } catch (e) {
          toast(msg(e), 'error');
        }
        if (status) status.textContent = '';
      })();
    }
  }
  if (t.id === 'file-main') {
    const file = t.files?.[0];
    t.value = '';
    if (file) void uploadMain(file);
  }
}

document.addEventListener('dragover', (e) => {
  const drop = (e.target as HTMLElement).closest('#drop');
  if (drop) {
    e.preventDefault();
    drop.classList.add('over');
  }
});
document.addEventListener('dragleave', (e) => (e.target as HTMLElement).closest?.('#drop')?.classList.remove('over'));
document.addEventListener('drop', (e) => {
  const drop = (e.target as HTMLElement).closest('#drop');
  if (!drop) return;
  e.preventDefault();
  drop.classList.remove('over');
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length) void addFiles(files);
});

void start();
