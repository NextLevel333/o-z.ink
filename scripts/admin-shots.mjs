// Captures admin dashboard screenshots (demo build). Usage: node scripts/admin-shots.mjs [baseUrl] [outDir]
import { mkdirSync } from 'node:fs';
import { chromium, devices } from '@playwright/test';

const base = process.argv[2] ?? 'http://127.0.0.1:4321/admin/';
const out = process.argv[3] ?? 'preview/admin';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const problems = [];

async function run(name, options, steps) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`${name}: ${m.text()}`));
  await page.goto(base, { waitUntil: 'networkidle' });
  await steps(page, (n, full = false) => page.screenshot({ path: `${out}/${name}-${n}.png`, fullPage: full }));
  await ctx.close();
}

const flow = (mobile) => async (page, shot) => {
  await shot('1-login');
  await page.getByRole('button', { name: 'Enter as Owner' }).click();
  await page.waitForSelector('.stats');
  await shot('2-overview', true);
  await page.goto(`${base}#/library`);
  await page.waitForSelector('#list .row');
  await page.waitForTimeout(500);
  await shot('3-library');
  await page.locator('#list .row .thumb').nth(1).click();
  await page.waitForSelector('dialog[open] .editor');
  await page.waitForTimeout(400);
  await shot('4-editor');
  await page.keyboard.press('Escape');
  await page.goto(`${base}#/upload`);
  await page.waitForSelector('#drop');
  await shot('5-upload');
  await page.goto(`${base}#/site`);
  await page.waitForSelector('form[data-form=site]');
  await shot('6-site-info', true);
  if (mobile) {
    await page.goto(`${base}#/overview`);
    await page.waitForSelector('.stats');
    await shot('7-mobile-nav');
  }
};

await run('desktop', { viewport: { width: 1440, height: 900 } }, flow(false));
await run('mobile', { ...devices['iPhone 14'] }, flow(true));
await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
