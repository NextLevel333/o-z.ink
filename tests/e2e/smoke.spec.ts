import { expect, test } from '@playwright/test';

const URL = process.env.E2E_URL ?? 'http://127.0.0.1:4321/';
const MAIL = 'mailto:360ozink@gmail.com';

test.beforeEach(async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('requestfailed', (r) => problems.push(`failed ${r.url()}`));
  (page as unknown as { problems: string[] }).problems = problems;
});

test.afterEach(async ({ page }) => {
  expect((page as unknown as { problems: string[] }).problems).toEqual([]);
});

test('hero, booking links and SEO basics', async ({ page }) => {
  await page.goto(URL);
  await expect(page).toHaveTitle(/O-Z\.INK/);
  await expect(page.locator('h1')).toHaveText('o-z.ink');
  await expect(page.locator(`a[href="${MAIL}"]`).first()).toBeVisible();
  expect(await page.locator(`a[href="${MAIL}"]`).count()).toBeGreaterThanOrEqual(2);
  await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://o-z.ink/');
});

test('all published artwork loads and archived images are absent', async ({ page, request }) => {
  await page.goto(URL);
  const pieces = page.locator('[data-piece]');
  await expect(pieces).toHaveCount(15);
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll<HTMLImageElement>('.piece-img img')) {
      img.loading = 'eager';
      img.scrollIntoView();
    }
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLImageElement>('.piece-img img')].every((i) => i.complete && i.naturalWidth > 0),
      ),
    )
    .toBe(true);
  for (const path of ['images/1.2.png', 'images/2.6.png', 'images/8.jpg']) {
    expect((await request.get(URL + path)).status()).toBe(404);
  }
});

test('desktop navigation jumps to sections', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(URL);
  await page.locator('#site-nav a[href="#artist"]').click();
  await expect(page).toHaveURL(/#artist$/);
  await expect(page.locator('#artist')).toBeInViewport();
  await page.locator('#site-nav a[href="#book"]').click();
  await expect(page.locator('#book')).toBeInViewport();
});

test('lightbox opens, navigates, and closes with focus restored', async ({ page }) => {
  await page.goto(URL);
  const first = page.locator('[data-piece]').first();
  await first.scrollIntoViewIfNeeded();
  await first.click();
  const lb = page.locator('#lightbox');
  await expect(lb).toBeVisible();
  await expect(lb.locator('.lb-count')).toContainText('01');
  await page.keyboard.press('ArrowRight');
  await expect(lb.locator('.lb-count')).toContainText('02');
  await page.keyboard.press('ArrowLeft');
  await expect(lb.locator('.lb-count')).toContainText('01');
  await page.keyboard.press('Escape');
  await expect(lb).toBeHidden();
  await expect(first).toBeFocused();
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('menu opens, links navigate, and it closes', async ({ page }) => {
    await page.goto(URL);
    const btn = page.locator('.menu-btn');
    await btn.click();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    await page.locator('#site-nav a[href="#work"]').click();
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#work')).toBeInViewport();
  });

  test('no horizontal overflow', async ({ page }) => {
    await page.goto(URL);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

// Admin dashboard (demo mode). Run after `npm run build:preview`; on a default build it only checks the locked page.
test('admin: unconfigured build is locked, demo build supports the core flow', async ({ page }) => {
  await page.goto(`${URL}admin/`);
  await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(1);
  if (await page.getByText('Not configured').count()) return;

  await page.getByRole('button', { name: 'Enter demo' }).click();
  await expect(page.getByRole('heading', { name: /Your studio/ })).toBeVisible();
  await page.getByRole('link', { name: /Artwork/ }).first().click();
  const rows = page.locator('#list .row');
  await expect(rows.first()).toBeVisible();
  const first = await rows.first().locator('b').textContent();
  await rows.first().getByRole('button', { name: /Move .* down/ }).click();
  await expect(rows.nth(1).locator('b')).toHaveText(first!);
  await page.locator('#search').fill('zzzz-nothing');
  await expect(page.getByText('No artwork matches')).toBeVisible();

  await page.getByRole('link', { name: /Site info/ }).first().click();
  await expect(page.locator('input[name="email"]')).toBeEnabled();
  await expect(page.locator('textarea[name="bio"]')).toBeEnabled();
});
