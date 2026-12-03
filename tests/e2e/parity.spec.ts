import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

const LEGACY = 'http://127.0.0.1:4322/';
const ASTRO = 'http://127.0.0.1:4321/';

const VIEWPORTS: Array<{ name: string; options: BrowserContextOptions }> = [
  { name: 'mobile-390', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } },
  { name: 'tablet-768', options: { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } },
  { name: 'desktop-1440', options: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 } },
];

// Deterministic Math.random (mulberry32) so script.js particles render identically on both sites.
const SEEDED_RANDOM = `(() => { let s = 333 >>> 0; Math.random = () => {
  s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();`;

const legacyImages = execFileSync('git', ['ls-tree', '--name-only', 'legacy-v1', 'images/'], { encoding: 'utf8' })
  .trim()
  .split('\n');
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

/** Loads a page under a paused clock, reveals all scroll-triggered sections, and returns to the top. */
async function settle(page: Page, url: string, viewportHeight: number) {
  // Pause before navigation so script.js timers only advance via explicit runFor(), never with wall-clock time.
  await page.clock.install({ time: new Date('2026-01-31T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-31T00:00:01Z'));
  await page.addInitScript(SEEDED_RANDOM);
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => undefined))));
  await page.clock.runFor(1_000); // body fade-in timeout + exactly two particle ticks
  expect(await page.locator('.particle').count()).toBe(2);

  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= height; y += Math.floor(viewportHeight / 2)) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), y);
    await page.waitForTimeout(40);
  }
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll('.fade-in-section, .gallery-item')].every((el) => el.classList.contains('visible')),
      ),
    )
    .toBe(true);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>('.hero-content')?.style.transform)).toBe('translateY(0px)');
  expect(await page.locator('.particle').count()).toBe(2);
}

async function capture(browser: Browser, options: BrowserContextOptions, url: string) {
  const context = await browser.newContext({ ...options, reducedMotion: 'no-preference' });
  try {
    const page = await context.newPage();
    await settle(page, url, options.viewport!.height);
    return await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  } finally {
    await context.close();
  }
}

test.describe('visual parity with legacy-v1', () => {
  for (const { name, options } of VIEWPORTS) {
    test(`${name} full-page screenshot matches`, async ({ browser }, testInfo) => {
      const legacyShot = await capture(browser, options, LEGACY);
      const astroShot = await capture(browser, options, ASTRO);

      mkdirSync('test-results/parity', { recursive: true });
      writeFileSync(`test-results/parity/${name}-legacy.png`, legacyShot);
      writeFileSync(`test-results/parity/${name}-astro.png`, astroShot);
      const baselinePath = testInfo.snapshotPath(`${name}.png`);
      mkdirSync(dirname(baselinePath), { recursive: true });
      writeFileSync(baselinePath, legacyShot);

      testInfo.annotations.push({ type: 'pixel-identical', description: String(legacyShot.equals(astroShot)) });
      expect(astroShot).toMatchSnapshot(`${name}.png`, { maxDiffPixelRatio: 0.001 });
    });
  }
});

test.describe('structural and behavioural parity', () => {
  test('normalized DOM matches legacy-v1 (ignoring comments and whitespace)', async ({ page, request }) => {
    const [legacyHtml, astroHtml] = await Promise.all([LEGACY, ASTRO].map((u) => request.get(u).then((r) => r.text())));
    expect(astroHtml.trimStart().startsWith('<!DOCTYPE html>')).toBe(true);
    await page.goto('about:blank');
    const normalize = (html: string) =>
      page.evaluate((source) => {
        type N = { tag: string; attrs: string[][]; children: Array<N | string> } | string | null;
        const walk = (node: Node): N => {
          if (node.nodeType === Node.TEXT_NODE) return node.textContent!.replace(/\s+/g, ' ').trim() || null;
          if (node.nodeType !== Node.ELEMENT_NODE) return null;
          const el = node as Element;
          return {
            tag: el.tagName.toLowerCase(),
            attrs: [...el.attributes].map((a) => [a.name, a.value]).sort(),
            children: [...el.childNodes].map(walk).filter((c): c is Exclude<N, null> => c !== null),
          };
        };
        return walk(new DOMParser().parseFromString(source, 'text/html').documentElement);
      }, html);
    expect(await normalize(astroHtml)).toEqual(await normalize(legacyHtml));
  });

  test('production page is indexable and has no injected scripts or meta', async ({ page }) => {
    await page.goto(ASTRO);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    await expect(page.locator('meta[name="generator"]')).toHaveCount(0);
    expect(await page.locator('script').evaluateAll((s) => s.map((el) => el.getAttribute('src')))).toEqual(['script.js']);
  });

  test('serves every legacy asset URL with identical bytes; repo-only files are not served', async ({ request }) => {
    for (const path of ['CNAME', 'styles.css', 'script.js', 'cursor.svg', ...legacyImages]) {
      const [legacy, astro] = await Promise.all([request.get(LEGACY + path), request.get(ASTRO + path)]);
      expect(legacy.status(), `legacy ${path}`).toBe(200);
      expect(astro.status(), `astro ${path}`).toBe(200);
      expect(sha256(await astro.body()), path).toBe(sha256(await legacy.body()));
    }
    expect((await request.get(ASTRO + 'CNAME')).ok() && (await (await request.get(ASTRO + 'CNAME')).text()).trim()).toBe('o-z.ink');
    for (const path of ['README.md', 'LICENSE']) expect((await request.get(ASTRO + path)).status(), path).toBe(404);
  });

  test('gallery, booking link and runtime behaviour match legacy-v1 without errors', async ({ browser }) => {
    const inspect = async (url: string) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
      page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
      await page.goto(url, { waitUntil: 'load' });
      const result = await page.evaluate(() => ({
        items: [...document.querySelectorAll('.gallery-item')].map((el) => ({
          src: el.querySelector('img')!.getAttribute('src'),
          title: el.querySelector('h3')!.textContent,
          loaded: (el.querySelector('img') as HTMLImageElement).naturalWidth > 0,
        })),
        mailto: [...document.querySelectorAll('a[href^="mailto:"]')].map((a) => [a.getAttribute('href'), a.textContent]),
      }));
      await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
      await page.waitForTimeout(200);
      const hero = await page.evaluate(() => document.querySelector<HTMLElement>('.hero-content')!.style.transform);
      const revealed = await page.locator('.gallery-item.visible').count();
      await context.close();
      return { ...result, hero, revealedSome: revealed > 0, errors };
    };

    const [legacy, astro] = [await inspect(LEGACY), await inspect(ASTRO)];
    expect(astro.errors).toEqual([]);
    expect(legacy.errors).toEqual([]);
    expect(astro.items).toHaveLength(15);
    expect(astro.items.every((i) => i.loaded)).toBe(true);
    expect(astro.items).toEqual(legacy.items);
    for (const archived of ['images/1.2.png', 'images/2.6.png', 'images/8.jpg']) {
      expect(astro.items.map((i) => i.src)).not.toContain(archived);
    }
    expect(astro.mailto).toEqual([['mailto:360ozink@gmail.com', 'Contact Me']]);
    expect(astro.mailto).toEqual(legacy.mailto);
    expect(astro.hero).toBe('translateY(150px)');
    expect(astro.hero).toBe(legacy.hero);
    expect(astro.revealedSome).toBe(legacy.revealedSome);
  });
});
