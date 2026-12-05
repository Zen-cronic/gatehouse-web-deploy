import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkSurfacePaint } from './surface-paint.mjs';
import { catalog } from '../public/catalog.js';
import { catalogIds } from '../public/catalog-ids.js';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const origin = 'https://gatehouse.invalid';
const fixtureClock = new Date('2026-12-05T16:00:00Z');
const assets = new URL('../public/', import.meta.url);
const previews = new URL('../previews/', import.meta.url);
const events = catalog.map(row => ({
  id: catalogIds[row.art],
  title: row.title,
  description: row.description,
  status: 'published',
  timezone: 'America/Toronto',
  starts_at: row.date + 'T' + row.start + ':00-05:00',
  ends_at: row.date + 'T' + row.end + ':00-05:00',
  ...(row.art === 'record' && { tax_rate_bps: 0 }),
}));
const press = events.find(event => event.id === catalogIds.press);
const org = { id: 'studio', name: 'Fixture Studio', role: 'owner' };
const pressPath = '/local/api/orgs/' + org.id + '/events/' + press.id;
const roster = ['Studio Guest', 'Press Reader', 'Press Printer'].map(holder_name => ({
  holder_name, ticket_type_id: 'admission', status: 'valid',
}));

function attendees(url) {
  assert.equal(url.searchParams.get('limit'), '100');
  const cursor = url.searchParams.get('cursor');
  assert.ok(cursor === null || cursor === 'second');
  const query = (url.searchParams.get('q') || '').toLowerCase();
  const matches = roster.filter(ticket => ticket.holder_name.toLowerCase().includes(query));
  if (cursor) return { items: matches.slice(1) };
  return { items: matches.slice(0, 1), next_cursor: matches.length > 1 ? 'second' : null };
}

async function fixtures(route) {
  const url = new URL(route.request().url());
  assert.equal(url.origin, origin);
  const path = url.pathname;
  const receipt = { id: 'fixture-receipt', event_id: press.id, status: 'paid', total_cents: 0,
    items: [{ ticket_type_id: 'admission', quantity: 1 }] };
  const ticket = { order_id: receipt.id, event_id: press.id, ticket_type_id: 'admission', status: 'valid' };
  if (path === '/local/session') return route.fulfill({ json: { kind: 'guest', guest: 'fixture-guest' } });
  assert.equal(route.request().method(), 'GET');
  if (path === '/local/orders/fixture-receipt') return route.fulfill({ json: {
    order: receipt, tickets: [ticket],
  } });
  if (path === '/local/orders/fixture-hold') return route.fulfill({ json: { order: {
    ...receipt, id: 'fixture-hold', event_id: catalogIds.record, status: 'pending', can_manage: true,
    expires_at: new Date(fixtureClock.getTime() + 60 * 60 * 1000).toISOString(), total_cents: 1800,
  } } });
  if (path === '/local/wallet') return route.fulfill({ json: { orders: [receipt], tickets: [ticket] } });
  if (path === '/local/api/orgs/' + org.id + '/events') return route.fulfill({ json: { items: events } });
  if (path === '/local/account') return route.fulfill({ json: { user: { id: 'fixture-owner' } } });
  if (path === '/local/api/orgs') return route.fulfill({ json: { items: [org] } });
  if (path === '/local/api/orgs/' + org.id) return route.fulfill({ json: { org } });
  if (path === pressPath) return route.fulfill({ json: {
    event: press, ticket_types: [{ id: 'admission', name: 'General admission' }],
  } });
  if (path === pressPath + '/attendees') return route.fulfill({ json: attendees(url) });
  if (path === '/local/events') return route.fulfill({ json: { events } });
  if (path.startsWith('/local/events/')) {
    const index = events.findIndex(e => path === '/local/events/' + e.id);
    assert.ok(index >= 0, path);
    const tickets = [{
      id: 'admission',
      name: 'General admission',
      price_cents: catalog[index].price,
      remaining: 8,
      max_per_order: 4,
    }];
    return route.fulfill({ json: { event: events[index], tickets } });
  }
  if (/^\/button-sounds\/hi75-soft-[1-7]\.mp3$/.test(path)) {
    return route.fulfill({ path: fileURLToPath(new URL(path.slice(1), assets)), contentType: 'audio/mpeg' });
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  assert.match(file, /^(?:[\w-]+\.(?:html|css|js|png)|fonts\/[\w-]+\.(?:ttf|woff2)|posters\/[\w-]+\.webp)$/);
  return route.fulfill({ path: fileURLToPath(new URL(file, assets)) });
}

async function capture(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, img => img.decode()));
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
  await page.screenshot({ path: fileURLToPath(new URL(name + '.png', previews)) });
}

const style = (locator, property) => locator.first().evaluate((el, key) => getComputedStyle(el)[key], property);
const surface = page => page.locator('body').getAttribute('data-surface');

async function tabTo(page, target) {
  await page.mouse.move(0, 0);
  const limit = 1 + await page.locator('a[href], button, input, select, summary, [tabindex]').count();
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(el => el === document.activeElement)) {
      assert.ok(await target.evaluate(el => el.matches(':focus-visible') && !el.matches(':hover')));
      return;
    }
  }
  assert.fail('Tab did not reach ' + target);
}

function channels(cssColor) {
  assert.match(cssColor, /^rgb\(\d+, \d+, \d+\)$/);
  return cssColor.match(/\d+/g).map(Number);
}

function contrast(foreground, background) {
  function luminance(rgb) {
    const [r, g, b] = rgb.map(value => value / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function checkRing(link, backing, color) {
  assert.equal(await style(link, 'outlineStyle'), 'solid');
  assert.equal(await style(link, 'outlineWidth'), '3px');
  assert.ok(parseFloat(await style(link, 'outlineOffset')) >= 0);
  assert.equal(await style(link, 'outlineColor'), color);
  assert.ok(contrast(channels(color), channels(await style(backing, 'backgroundColor'))) >= 3, String(link));
}

// Sample the painted background behind the label, including the translucent room lighting.
async function checkTextContrast(label) {
  const fg = channels(await style(label, 'color'));
  const png = await label.screenshot({ style: '* { -webkit-text-fill-color: transparent !important; } svg[aria-hidden="true"] { visibility: hidden !important; }' });
  const samples = await label.page().evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const samples = [];
    for (const x of [0.1, 0.5, 0.9]) {
      for (const y of [0.25, 0.75]) {
        samples.push(Array.from(ctx.getImageData(Math.floor(x * img.width), Math.floor(y * img.height), 1, 1).data).slice(0, 3));
      }
    }
    return samples;
  }, png.toString('base64'));
  const minimum = Math.min(...samples.map(bg => contrast(fg, bg)));
  assert.ok(minimum >= 4.5, label + ' text contrast was ' + minimum.toFixed(2) + ':1');
  return minimum;
}

async function checkLanding(page) {
  async function layout(look) {
    await page.goto(origin + '/?look=' + look + '#/home');
    await page.locator('.lp-entry').first().waitFor();
    assert.equal(await surface(page), 'landing');
    assert.equal(await page.locator('body').getAttribute('data-look'), look);
    return page.evaluate(async () => {
      await document.fonts.ready;
      const hero = document.querySelector('.lp-hero');
      return {
        columns: getComputedStyle(hero).gridTemplateColumns,
        accent: getComputedStyle(document.querySelector('.lp-primary')).backgroundColor,
        grid: getComputedStyle(document.querySelector('.lp-agenda')).gridTemplateColumns,
        fits: document.documentElement.scrollWidth <= innerWidth,
      };
    });
  }
  const poster = await layout('poster');
  assert.equal(poster.fits, true);
  assert.deepEqual(await layout('calendar'), poster);
  // Landing currently has no filters. Probe the mobile cascade on its actual body.
  assert.deepEqual(await page.evaluate(() => {
    const filters = document.createElement('div');
    filters.className = 'filters';
    document.querySelector('main').append(filters);
    const css = getComputedStyle(filters);
    const result = [css.flexWrap, css.overflowX];
    filters.remove();
    return result;
  }), ['nowrap', 'auto']);
}

async function checkRecord(page) {
  await page.goto(origin + '/?look=calendar#/event/' + catalogIds.record);
  const record = page.locator('.detail > .poster[data-cover="record"]');
  await record.waitFor();
  assert.equal(await surface(page), 'booking');
  const sheen = () => record.evaluate(el => {
    const css = getComputedStyle(el, '::after');
    const swatch = document.createElement('span');
    swatch.style.color = 'color-mix(in srgb, var(--ink) 80%, transparent)';
    el.append(swatch);
    const highlight = getComputedStyle(swatch).color;
    swatch.remove();
    return { name: css.animationName, count: css.animationIterationCount, image: css.backgroundImage, highlight };
  });
  assert.equal((await sheen()).name, 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const motion = await sheen();
  assert.equal(motion.name, 'groove-light');
  assert.equal(motion.count, '1');
  assert.match(motion.image, /^conic-gradient\(/);
  assert.ok(motion.image.includes(motion.highlight), motion.image);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await sheen()).name, 'none');

  await page.getByLabel('Promo code (optional)').fill('!');
  await page.getByRole('button', { name: 'Reserve tickets' }).click();
  const alert = page.locator('#feedback.alert');
  await alert.waitFor();
  assert.match(await alert.innerText(), /Enter a code/);
  await checkTextContrast(alert);
}

async function checkHostSearch(page, gradient) {
  await page.goto(origin + '/?look=calendar#/host/' + org.id + '/events/' + press.id + '/door');
  const names = page.locator('.desk-list .desk-copy strong');
  await names.first().waitFor();
  assert.equal(await surface(page), 'workspace');
  assert.equal(await style(page.locator('.room-light'), 'backgroundImage'), gradient);
  assert.deepEqual(await names.allTextContents(), ['Studio Guest', 'Press Reader', 'Press Printer']);
  const search = page.getByRole('searchbox', { name: 'Search by name or email' });
  await search.fill('Press');
  const submit = page.getByRole('button', { name: 'Search attendees' });
  await tabTo(page, submit);
  await checkTextContrast(submit);
  await page.keyboard.press('Enter');
  const clear = page.getByRole('button', { name: 'Clear search' });
  await clear.waitFor();
  assert.deepEqual(await names.allTextContents(), ['Press Reader', 'Press Printer']);
  await clear.click();
  await page.getByText('Studio Guest', { exact: true }).waitFor();
  assert.deepEqual(await names.allTextContents(), ['Studio Guest', 'Press Reader', 'Press Printer']);
}

async function check(page, size) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', fixtures);
  await page.clock.setFixedTime(fixtureClock);
  if (size === 'mobile') await checkLanding(page);
  await page.goto(origin + '/?look=poster#/');
  await page.locator('.feature').waitFor();
  const gradient = await style(page.locator('.room-light'), 'backgroundImage');
  const ink = await style(page.locator('.intro h1'), 'color');
  const action = await style(page.locator('.view-switch [aria-pressed=true]'), 'backgroundColor');
  const rule = await style(page.locator('.feature'), 'borderTopColor');

  await page.goto(origin + '/?look=calendar#/');
  const rows = page.locator('.calendar-index .listrow');
  await rows.first().waitFor();
  const calendar = page.getByRole('button', { name: 'Calendar', exact: true });
  assert.equal(await surface(page), 'discover');
  assert.equal(await calendar.getAttribute('aria-pressed'), 'true');
  if (size === 'mobile') assert.equal(await style(page.locator('.filters'), 'flexWrap'), 'wrap');
  assert.equal(await style(page.locator('.room-light'), 'backgroundImage'), gradient);
  assert.equal(await style(page.locator('.intro h1'), 'color'), ink);
  assert.equal(await style(calendar, 'backgroundColor'), action);
  // The mark, controls, and focus ring use distinct swatches from the selected palette.
  const pink = 'rgb(233, 188, 200)';
  const focus = 'rgb(244, 201, 213)';
  assert.equal(action, 'rgb(230, 163, 179)');
  assert.equal(await style(page.locator('header svg'), 'color'), pink);
  assert.equal(await style(page.locator('.calendar-reel'), 'borderTopColor'), rule);
  const wash = 'rgb(67, 67, 70)';
  assert.match(gradient, /linear-gradient/);
  await capture(page, 'calendar-shared-' + size);

  for (const [shell, name] of [['header', 'Discover'], ['footer', 'Discover in Toronto']]) {
    const shellLink = page.locator(shell).getByRole('link', { name, exact: true });
    await tabTo(page, shellLink);
    await checkRing(shellLink, page.locator(shell), focus);
  }
  const frames = page.locator('.film-frames a');
  const shownCovers = () => frames.locator('img:visible').evaluateAll(async images => {
    await Promise.all(images.map(img => img.decode()));
    return images.map(img => [img.closest('a').hash, new URL(img.currentSrc).pathname]);
  });
  const expectedCovers = catalog.map(row => ['#/event/' + catalogIds[row.art], '/posters/' + row.art + '.webp']);
  const firstPage = page.getByRole('button', { name: 'Covers 1–4', exact: true });
  const nextPage = page.getByRole('button', { name: 'Covers 5–8', exact: true });
  assert.equal(await firstPage.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await shownCovers(), expectedCovers.slice(0, 4));
  await tabTo(page, frames.first());
  await checkRing(frames.first(), page.locator('.calendar-reel'), focus);
  await nextPage.click();
  assert.equal(await nextPage.getAttribute('aria-pressed'), 'true');
  assert.equal(await firstPage.getAttribute('aria-pressed'), 'false');
  await nextPage.hover();
  assert.equal(await style(nextPage, 'backgroundColor'), 'rgb(245, 203, 218)');
  await page.mouse.move(0, 0);
  await page.mouse.move(0, 0);
  assert.equal(await style(nextPage, 'backgroundColor'), action);
  assert.deepEqual(await shownCovers(), expectedCovers.slice(4, 8));
  await page.getByRole('button', { name: 'Workshops', exact: true }).click();
  assert.deepEqual(await rows.locator('h3').allTextContents(), ['Cut Paper Workshop', 'Wheel Throwing After Work']);
  await rows.first().hover();
  assert.equal(await style(rows, 'backgroundColor'), wash);
  await tabTo(page, rows.first());
  assert.equal(await style(rows, 'backgroundColor'), wash);
  await checkRing(rows.first(), rows.first(), focus);
  await page.keyboard.press('Enter');
  await page.locator('.details').getByRole('heading', { name: 'Cut Paper Workshop', exact: true }).waitFor();
  assert.equal(await surface(page), 'booking');
  assert.equal(await style(page.locator('.room-light'), 'backgroundImage'), gradient);
  const reserve = page.getByRole('button', { name: 'Reserve tickets' });
  assert.ok(await reserve.isEnabled());
  assert.equal(await style(reserve, 'backgroundColor'), action);
  await capture(page, 'calendar-detail-' + size);
  await checkTextContrast(reserve);
  await tabTo(page, reserve);
  await checkTextContrast(reserve);

  await page.goto(origin + '/?look=calendar#/order/fixture-receipt');
  const slip = page.locator('.ticket-slip');
  await slip.getByRole('heading', { name: press.title }).waitFor();
  assert.equal(await surface(page), 'booking');
  for (const label of ['.ticket-main h2', '.date', '.ticket-main p:last-child', '.ticket-stub span', '.ticket-stub strong']) {
    await checkTextContrast(slip.locator(label));
  }
  await checkRecord(page);
  await checkHostSearch(page, gradient);
  await checkSurfacePaint(page, { size, origin, previews, checkTextContrast });
  assert.deepEqual(errors, []);
}

await mkdir(previews, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PREVIEW_CHROMIUM });
try {
  for (const [size, width, height] of [['desktop', 1440, 960], ['mobile', 375, 812]]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce', offline: true, serviceWorkers: 'block' });
    await check(page, size);
    await page.close();
    console.log('PASS Calendar keyboard navigation, covers, contrast, motion preferences and host search at ' + width + 'px');
  }
} finally {
  await browser.close();
}
