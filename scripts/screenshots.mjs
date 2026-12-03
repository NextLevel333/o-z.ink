// Captures desktop/mobile screenshots of a running preview. Usage: node scripts/screenshots.mjs [baseUrl] [outDir]
import { mkdirSync } from 'node:fs';
import { chromium, devices } from '@playwright/test';

const base = process.argv[2] ?? 'http://127.0.0.1:4321/';
const out = process.argv[3] ?? 'artifacts/redesign';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const problems = [];

async function session(name, contextOptions, steps) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.on('console', (m) => m.type() === 'error' && problems.push(`${name} console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`${name} pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`${name} failed: ${r.url()}`));
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2400); // hero entrance animation
  await steps(page);
  await context.close();
}

const revealAll = async (page) => {
  await page.evaluate(() => document.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-in')));
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 400));
    document.querySelectorAll('img[loading=lazy]').forEach((i) => i.scrollIntoView({ block: 'center' }));
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() => [...document.querySelectorAll('img[src]')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 15000 }).catch(async () => {
    const bad = await page.evaluate(() => [...document.querySelectorAll('img[src]')].filter((i) => !(i.complete && i.naturalWidth > 0)).map((i) => `${i.loading}:${i.currentSrc || i.src}`));
    problems.push(`images not loaded: ${bad.join(', ')}`);
  });
  await page.waitForTimeout(1300);
};

await session('desktop', { viewport: { width: 1440, height: 900 } }, async (page) => {
  await page.screenshot({ path: `${out}/desktop-hero.png` });
  await revealAll(page);
  await page.evaluate(() => document.getElementById('work').scrollIntoView());
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/desktop-gallery.png` });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${out}/desktop-full.jpg`, fullPage: true, type: 'jpeg', quality: 82 });
  await page.locator('[data-piece]').nth(2).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/desktop-lightbox.png` });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(700);
  const title = await page.locator('.lb-title').textContent();
  if (title !== 'Reflections') problems.push(`lightbox next expected Reflections, got ${title}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  if (await page.locator('#lightbox[open]').count()) problems.push('lightbox did not close on Escape');
});

await session('mobile', { ...devices['iPhone 14'] }, async (page) => {
  await page.screenshot({ path: `${out}/mobile-hero.png` });
  await page.locator('.menu-btn').tap();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/mobile-menu.png` });
  await page.locator('.menu-btn').tap();
  await revealAll(page);
  await page.evaluate(() => document.getElementById('work').scrollIntoView());
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/mobile-gallery.png`, scale: 'css' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${out}/mobile-full.jpg`, fullPage: true, type: 'jpeg', quality: 82, scale: 'css' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) problems.push(`mobile horizontal overflow ${overflow}px`);
  await page.locator('[data-piece]').nth(1).tap();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/mobile-lightbox.png` });
});

await browser.close();
console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'no console errors, failed requests or interaction problems');
