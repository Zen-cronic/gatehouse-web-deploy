import assert from 'node:assert/strict';
import { catalog } from '../public/catalog.js';
import { catalogIds } from '../public/catalog-ids.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(process.env.PLAYWRIGHT_MODULE)
    : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM
    ? { executablePath: process.env.PREVIEW_CHROMIUM }
    : {},
);
const home = 'http://127.0.0.1:18480/';
async function snap(p, name) {
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.querySelectorAll('.lp-hero img')].map((i) => i.decode()),
    );
    window.scrollTo({ top: 0, behavior: 'instant' });
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
  });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await p.screenshot({ path: resolve('previews', name + '.png') });
}
const heading = (p, n) =>
  p
    .getByRole('heading', { name: n, exact: true })
    .first()
    .waitFor({ timeout: 8000 });
const clockStart = new Date('2026-12-05T16:00:00Z');
const fixtures = catalog.map((event) => ({
  id: catalogIds[event.art],
  title: event.title,
  description: event.description,
  status: 'published',
  timezone: 'America/Toronto',
  starts_at: event.date + 'T' + event.start + ':00-05:00',
  ends_at: event.date + 'T' + event.end + ':00-05:00',
}));
async function fixtureSchedule(page, events) {
  await page.route('**/local/events', (route) =>
    route.fulfill({ json: { events } }),
  );
  await page.route('**/local/events/*', (route) => {
    const event = events.find(
      (e) => e.id === new URL(route.request().url()).pathname.split('/').at(-1),
    );
    return route.fulfill(
      event
        ? {
            json: {
              event,
              tickets: [
                {
                  id: 'admission',
                  name: 'Admission',
                  price_cents: 1000,
                  remaining: 5,
                  max_per_order: 5,
                },
              ],
            },
          }
        : { status: 404, json: { error: 'not_found' } },
    );
  });
}
async function liveSmoke(size, width, height) {
  const p = await browser.newPage({
    viewport: { width, height },
    reducedMotion: 'reduce',
  });
  try {
    const listing = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/local/events',
    );
    await p.goto(home);
    await heading(p, 'Go out in Toronto.');
    const response = await listing;
    assert.ok(response.ok());
    const { events } = await response.json();
    await p.locator('[data-landing-events]:not([aria-busy])').waitFor();
    const now = await p.evaluate(() => Date.now());
    const eligible = events
      .filter(
        (e) =>
          Object.values(catalogIds).includes(e.id) &&
          e.status === 'published' &&
          Date.parse(e.ends_at || e.starts_at) > now &&
          Number.isFinite(Date.parse(e.starts_at)),
      )
      .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
    assert.deepEqual(
      await p.locator('.lp-entry h3').allTextContents(),
      eligible.map((e) => e.title),
    );
    if (eligible.length)
      assert.equal(
        await p.locator('.lp-feature-link strong').textContent(),
        eligible[0].title,
      );
    else assert.equal(await p.locator('.lp-feature-link').count(), 0);
    await snap(p, 'landing-graphite-' + size);
    await p.locator('.lp-program').scrollIntoViewIfNeeded();
    await p.screenshot({
      path: resolve('previews', 'landing-agenda-' + size + '.png'),
    });
    await p.goto(home + '?look=poster#/');
    await heading(p, 'Discover events');
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({
      path: resolve('previews', 'landing-before-' + size + '.png'),
    });
    console.log(
      'PASS ' +
        size +
        ' live service: ' +
        eligible.length +
        ' current featured entries.',
    );
  } finally {
    await p.close();
  }
}

try {
  for (const [size, width, height] of [
    ['desktop', 1440, 960],
    ['mobile', 375, 812],
  ]) {
    const p = await browser.newPage({
      viewport: { width, height },
      reducedMotion: 'reduce',
    });
    await p.clock.setFixedTime(clockStart);
    await fixtureSchedule(p, fixtures);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.name));
    await p.goto(home);
    await heading(p, 'Go out in Toronto.');
    await p.keyboard.press('Tab');
    assert.equal(await p.locator(':focus').textContent(), 'Skip to events');
    await p.keyboard.press('Enter');
    assert.ok(
      await p.locator('main').evaluate((el) => el === document.activeElement),
    );
    await p.locator('.lp-entry').first().waitFor();
    assert.equal(await p.locator('.lp-entry').count(), 8);
    const photos = await p
      .locator('.lp-sleeve img')
      .evaluateAll((xs) => xs.map((x) => x.getAttribute('src')));
    assert.equal(new Set(photos).size, 8);
    const featured = p.locator('.lp-feature-link');
    assert.equal(
      await featured.getAttribute('href'),
      await p.locator('.lp-entry').first().getAttribute('href'),
    );
    assert.match(await featured.innerText(), /Side A, Side B/);
    assert.match(await featured.locator('small').innerText(), /Dec/);
    assert.equal(await p.getByRole('button', { name: /animation/i }).count(), 0);
    const style = () =>
      p.locator('.lp-table').evaluate((el) => getComputedStyle(el).transform);
    const scroll = (top) => p.evaluate(async (y) => {
      window.scrollTo({ top: y, behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, top);
    await scroll(190);
    assert.equal(await style(), 'none');
    await scroll(0);
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    const atRest = await style();
    assert.equal(await p.locator('.lp-machine').evaluate((el) =>
      el.getAnimations({subtree: true}).length), 0);
    await p.waitForTimeout(150);
    assert.equal(await style(), atRest);
    await scroll(190);
    assert.notEqual(await style(), atRest);
    const scrolled = await style();
    await p.waitForTimeout(150);
    assert.equal(await style(), scrolled);
    await p.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await style(), 'none');
    const shellColors = () => p.evaluate(() => ({
      ink: getComputedStyle(document.querySelector('header .wordmark')).color,
      mark: getComputedStyle(document.querySelector('header .wordmark svg')).color,
      background: getComputedStyle(document.querySelector('.room-light')).backgroundImage,
      browser: document.querySelector('meta[name="theme-color"]').content,
    }));
    const landingColors = await shellColors();
    await p.locator('.lp-program').scrollIntoViewIfNeeded();

    const first = p.locator('.lp-entry').first();
    const title = await first.locator('h3').textContent();
    await first.click();
    await heading(p, title);
    assert.deepEqual(await shellColors(), landingColors);
    await p.getByRole('link', { name: 'Gatehouse home' }).click();
    await heading(p, 'Go out in Toronto.');
    await featured.focus();
    await p.keyboard.press('Enter');
    await heading(p, title);
    await p.getByRole('link', { name: 'Gatehouse home' }).click();
    await heading(p, 'Go out in Toronto.');
    await p.getByRole('link', { name: 'Discover events', exact: true }).click();
    await heading(p, 'Discover events');
    assert.match(p.url(), /look=poster/);
    await p.goto(home + '?look=calendar#/');
    await heading(p, 'Discover events');
    assert.equal(await p.locator('body').getAttribute('data-look'), 'calendar');
    const calendarColors = await shellColors();
    const calendar = p.getByRole('button', { name: 'Calendar', exact: true, pressed: true });
    assert.equal(calendarColors.mark, 'rgb(233, 188, 200)');
    assert.equal(await calendar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(230, 163, 179)');
    assert.equal(calendarColors.background, landingColors.background);
    assert.equal(landingColors.browser, '#1d1d1e');
    assert.equal(calendarColors.browser, landingColors.browser);
    assert.equal(calendarColors.ink, landingColors.ink);
    await p.goto(home);
    await p.getByRole('link', { name: 'Host an event' }).click();
    await p.getByRole('button', { name: 'Try as owner' }).waitFor();
    await p.goto(home + '#/login');
    await p.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
    assert.equal(await p.locator('.lp').count(), 0);
    assert.deepEqual(errors, []);
    await p.close();
    await liveSmoke(size, width, height);
    console.log(
      'PASS ' +
        size +
        ': eight linked featured events, scroll-driven orbit, stationary artwork at rest, reduced motion, host, discovery, event and account routes.',
    );
  }
  const expiry = await browser.newPage({ reducedMotion: 'reduce' });
  await expiry.clock.install({ time: clockStart });
  const at = (ms) => new Date(clockStart.getTime() + ms).toISOString();
  const succession = [
    {
      ...fixtures[0],
      starts_at: at(-2000),
      ends_at: at(60000),
      timezone: 'Unknown/Local',
    },
    {
      ...fixtures[1],
      starts_at: at(-1000),
      ends_at: at(120000),
      timezone: 'America/Toronto',
    },
  ];
  await fixtureSchedule(expiry, succession);
  await expiry.goto(home);
  await expiry.locator('.lp-entry').first().waitFor();
  assert.equal(await expiry.locator('.lp-entry').count(), 2);
  assert.match(
    await expiry.locator('.lp-feature-link small').innerText(),
    /3:59 p.m. UTC/i,
  );
  assert.match(
    await expiry.locator('.lp-entry small').first().innerText(),
    /UTC/,
  );
  assert.doesNotMatch(
    await expiry.locator('.lp-entry small').last().innerText(),
    /UTC/,
  );
  await expiry.locator('.lp-feature-link').focus();
  await expiry.clock.fastForward(61000);
  assert.equal(
    await expiry.locator('.lp-feature-link strong').innerText(),
    succession[1].title,
  );
  assert.deepEqual(await expiry.locator('.lp-entry h3').allTextContents(), [
    succession[1].title,
  ]);
  assert.ok(
    await expiry
      .locator('.lp-feature-link')
      .evaluate((el) => el === document.activeElement),
  );
  await expiry.clock.fastForward(61000);
  assert.equal(await expiry.locator('.lp-feature-link').count(), 0);
  await expiry.getByRole('link', { name: 'Browse all events' }).waitFor();
  await expiry.close();
  const offline = await browser.newPage();
  let reads = 0;
  await offline.route('**/local/events', (r) =>
    r.fulfill(
      ++reads >= 4
        ? { status: 200, json: { events: [] } }
        : { status: 503, json: { error: 'unavailable' } },
    ),
  );
  await offline.goto(home);
  await heading(offline, 'Go out in Toronto.');
  const retry = offline.getByRole('button', { name: 'Try again' });
  await retry.focus();
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = offline.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/local/events' && r.status() === 503,
    );
    await offline.keyboard.press('Enter');
    await failed;
    await offline.locator('[data-landing-events]:not([aria-busy])').waitFor();
    assert.ok(await retry.evaluate((el) => el === document.activeElement));
  }
  await offline.keyboard.press('Enter');
  await offline.getByRole('link', { name: 'Browse all events' }).waitFor();
  assert.equal(reads, 4);
  await offline.close();
  console.log(
    'PASS deterministic expiry, hero succession, labelled UTC alongside local time, empty schedule, and two failed keyboard retries followed by success.',
  );
} finally {
  await browser.close();
}
