import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import axe from 'axe-core';
import { chromium } from 'playwright';
import { createApp } from '../server.js';

async function target() {
  if (process.env.CAMPUSCLAIM_URL)
    return { url: process.env.CAMPUSCLAIM_URL, close: async () => {} };
  const directory = await mkdtemp(join(tmpdir(), 'campusclaim-browser-'));
  const server = createApp({ directory }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function checkAccessibility(page, name) {
  const result = await page.evaluate(axe.source + '\n;axe.run()');
  assert.deepEqual(
    result.violations.map(({ id }) => id),
    [],
    name,
  );
}

async function checkDesktop(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  await page.getByRole('heading', { name: 'Top match' }).waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('img[data-item-photo]')].every(
      (image) => image.complete && image.naturalWidth > 0,
    ),
  );
  await checkAccessibility(page, 'Overview accessibility');
  await page.getByRole('button', { name: 'Run demo' }).press('Enter');
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Run demo' }).click();
  await page.getByRole('button', { name: 'Start fresh demo' }).click();
  await page.waitForURL('**/#matches');
  await page.getByRole('button', { name: 'Compare candidates' }).click();
  const comparison = page.getByRole('dialog');
  await comparison
    .getByRole('heading', { name: 'Compare candidates' })
    .waitFor();
  assert.equal(await comparison.locator('.candidate').count(), 2);
  assert.equal(await comparison.locator('.candidate img').count(), 2);
  await checkAccessibility(page, 'Candidate comparison accessibility');
  await comparison
    .getByRole('button', { name: /Review .* at Central Library/ })
    .click();
  assert.equal(
    await page.locator('.recovery-progress [aria-current="step"]').innerText(),
    'Ownership verified\nNext step',
  );
  await checkAccessibility(page, 'Ownership dialog accessibility');
  const answer = page.getByLabel('What is attached to the inner key loop?');
  await answer.fill('silver coin');
  await page.getByRole('button', { name: 'Verify my claim' }).click();
  await page.getByRole('alert').filter({ hasText: '2 tries left' }).waitFor();
  assert.equal(await page.locator('.pickup-code').count(), 0);
  await answer.fill('astronaut keychain, red');
  await page.getByRole('button', { name: 'Verify my claim' }).click();
  const code = await page.locator('.pickup-code strong').textContent();
  assert.match(code, /^\d{6}$/);
  await page.getByLabel('Simulate staff handover').fill(code);
  await page.getByRole('button', { name: 'Complete pickup' }).click();
  await page.getByRole('heading', { name: 'Item recovered' }).waitFor();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: 'Report lost item' }).click();
  await checkAccessibility(page, 'Report form accessibility');
  await page.getByLabel('Item name').fill('Smoke test backpack');
  await page.getByLabel('Category').selectOption('Bags');
  await page.getByLabel('Campus location').selectOption('Sports Complex');
  await page
    .getByLabel('Description')
    .fill('Black backpack with a striped front pocket and blue zipper.');
  const photoInput = page.getByLabel('Item photo');
  await photoInput.setInputFiles({
    name: 'invalid.webp',
    mimeType: 'image/webp',
    buffer: Buffer.from('invalid'),
  });
  await page
    .getByText('This photo could not be opened.', { exact: false })
    .waitFor();
  await photoInput.setInputFiles(
    fileURLToPath(
      new URL('../public/assets/backpack-sports.webp', import.meta.url),
    ),
  );
  await page.getByAltText('Photo preview').waitFor();
  await page.getByRole('button', { name: 'Submit report' }).click();
  await page.waitForURL(/#(?:reports|matches)$/);
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: 'Item reports', exact: true }).click();
  await page.getByRole('searchbox').fill('Smoke test backpack');
  await page
    .locator('.report-row')
    .filter({ hasText: 'Smoke test backpack' })
    .waitFor();
  assert.equal(await page.locator('.report-row').count(), 1);
  const photo = page.locator('.report-row img');
  await photo.waitFor();
  await page.waitForFunction(
    () => document.querySelector('.report-row img')?.naturalWidth > 0,
  );
  assert.match(await photo.getAttribute('src'), /^\/api\/photos\//);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkMobile(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  await page.route('**/assets/backpack.webp', (route) =>
    route.fulfill({ status: 404, body: 'Missing' }),
  );
  await page.goto(url);
  await page
    .locator('.match-image [aria-label^="Photo unavailable"]')
    .waitFor();
  assert.equal(
    await page
      .locator('.radar-sweep')
      .evaluate((el) => el.getAnimations().length),
    0,
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await page.getByRole('link', { name: 'Matches', exact: true }).click();
  await page.getByRole('heading', { name: 'Matches', exact: true }).waitFor();
  await page.close();
}

const app = await target();
try {
  const health = await fetch(new URL('/healthz', app.url));
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox'],
  });
  try {
    await checkDesktop(browser, app.url);
    await checkMobile(browser, app.url);
    console.log(
      'Public-ready browser smoke passed: reporting, search, photos, matching, verification, pickup, keyboard, mobile, and reduced motion.',
    );
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}
