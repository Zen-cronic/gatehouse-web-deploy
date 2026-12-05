import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { catalogIds } from '../public/catalog-ids.js';

const room = '.room-light';
const pages = [
  { name: 'landing', route: '#/home', ready: '.lp-entry', fields: ['.lp-hero'],
    labels: ['.lp-hero-copy p', '.lp-hero h1 span', '.lp-feature-link small', '.lp-primary'] },
  { name: 'poster', route: '?look=poster#/', ready: '.feature', fields: [room, '.feature-copy'],
    labels: ['.intro h1', '.feature-copy .date', '.feature-price', '.feature-button'] },
  { name: 'calendar', route: '?look=calendar#/', ready: '.calendar-index .listrow', fields: [room, '.calendar-reel'],
    labels: ['.location', '.calendar-index .venue', '.calendar-index .rowcopy .price', '.cover-pages .filter'] },
  { name: 'event', route: '#/event/' + catalogIds.record, ready: '[data-action=reserve]', fields: [room, '.details'],
    labels: ['.back', '.details > .date', '.details .venue', '.details .button'] },
  { name: 'checkout', route: '#/order/fixture-hold', ready: '.summary .poster img', fields: [room],
    labels: ['.checkout h1', '.summary small', '.checkout .note', '[data-action=pay]'] },
  { name: 'receipt', route: '#/order/fixture-receipt', ready: '.ticket-art img', fields: ['.ticket-slip'],
    labels: ['.ticket-main .date', '.ticket-main h2', '.ticket-stub strong'] },
  { name: 'wallet', route: '#/tickets', ready: '.wallet-line img', fields: [room],
    labels: ['.wallet h1', '.wallet .note', '.wallet-line .date', '.wallet-line .status'] },
  { name: 'sign-in', route: '#/login', ready: '[autocomplete=current-password]', fields: [room],
    labels: ['.desk-head h1', '.desk-head p', '.desk-form button'] },
  { name: 'host', route: '#/host/studio', ready: '.desk-hero img', fields: [room, '.desk-hero-copy'],
    labels: ['.desk-rail-title', '.desk-org', '.desk-hero h2', '.desk-hero p'] },
];

// A marker capture identifies pixels actually painted by this CSS background. Opaque
// artwork, text, controls, frames and other covering layers drop out of the mask.
async function paintedPixels({ original, smooth, marked, rect, region, angle }) {
  async function decode(data) {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height).data;
  }
  const [normal, clean, mask] = await Promise.all([original, smooth, marked].map(decode));
  const dx = Math.sin(angle * Math.PI / 180), dy = -Math.cos(angle * Math.PI / 180);
  const length = rect.width * dx + rect.height * dy;
  const bins = Array.from({ length: 20 }, () => ({ pixels: 0, red: 0, green: 0, blue: 0 }));
  let pixels = 0, darker = 0, lighter = 0, squared = 0;
  for (let y = Math.max(0, Math.ceil(region.y)); y < Math.min(innerHeight, region.y + region.height); y += 2) {
    for (let x = Math.max(0, Math.ceil(region.x)); x < Math.min(innerWidth, region.x + region.width); x += 2) {
      const i = (y * innerWidth + x) * 4;
      if (mask[i] !== 0 || mask[i + 1] !== 255 || mask[i + 2] !== 0) continue;
      const t = ((x - rect.x) * dx + (y - rect.y) * dy) / length;
      const bin = bins[Math.max(0, Math.min(19, Math.floor(t * 20)))];
      bin.pixels++;
      bin.red += clean[i];
      bin.green += clean[i + 1];
      bin.blue += clean[i + 2];
      const diff = normal[i + 1] - clean[i + 1];
      pixels++;
      if (diff <= -3) darker++;
      if (diff >= 3) lighter++;
      squared += diff ** 2;
    }
  }
  const profile = bins.flatMap((b, band) => b.pixels < 8 ? [] : [{
    band, rgb: [b.red, b.green, b.blue].map(v => Math.round(v / b.pixels)),
  }]);
  return { pixels, profile, darker: darker / pixels, lighter: lighter / pixels, rms: Math.sqrt(squared / pixels) };
}

const screenshotOptions = { animations: 'disabled', caret: 'hide' };
const smoothStyle = ':root { --grain: none !important; }';

async function checkField(page, selector, regionSelector = selector) {
  const field = page.locator(selector);
  if (selector !== room) await field.scrollIntoViewIfNeeded();
  const image = await field.evaluate(el => getComputedStyle(el).backgroundImage);
  assert.match(image, /grain\.png/);
  assert.match(image, /linear-gradient\(108deg/);
  const normal = await page.screenshot(screenshotOptions);
  const smooth = await page.screenshot({ ...screenshotOptions, style: smoothStyle });
  const marked = await page.screenshot({ ...screenshotOptions,
    style: selector + ' { background: rgb(0, 255, 0) !important; }' });
  const stats = await page.evaluate(paintedPixels, {
    original: normal.toString('base64'), smooth: smooth.toString('base64'), marked: marked.toString('base64'),
    rect: await field.boundingBox(), region: await page.locator(regionSelector).boundingBox(), angle: 108,
  });
  const { pixels, profile, darker, lighter, rms } = stats;
  assert.ok(pixels > 150, regionSelector + ' has too little exposed paint');
  assert.ok(darker > 0.1 && lighter > 0.1 && rms > 4, regionSelector + ' grain ' + JSON.stringify(stats));
  const peak = profile.reduce((a, b) => a.rgb[0] > b.rgb[0] ? a : b);
  assert.ok(peak.rgb[0] - peak.rgb[1] >= 9 && peak.rgb[2] > peak.rgb[1], regionSelector + ' rose crest');
  const edges = [profile[0], profile.at(-1)];
  const rise = edges.map(b => peak.rgb[0] - b.rgb[0]);
  // The record stage is the right-hand part of the desktop hero's continuous field.
  const range = selector === regionSelector ? Math.min(...rise) : Math.max(...rise);
  assert.ok(range >= 17, regionSelector + ' dark / light / dark profile ' + JSON.stringify(profile));
  return { selector: regionSelector, paintedBy: selector, pixels, edges: edges.map(b => b.rgb), peak: peak.rgb,
    rms: +rms.toFixed(2), darkerPercent: +(darker * 100).toFixed(1), lighterPercent: +(lighter * 100).toFixed(1) };
}

async function cropPair(page, dir, size) {
  // An exposed patch just inside the top edge of the hero. DPR 1 preserves every original pixel.
  const hero = await page.locator('.lp-hero').boundingBox();
  const clip = { x: Math.floor(hero.width * 0.43), y: Math.ceil(hero.y + 4), width: 192, height: 32 };
  for (const variant of ['grain', 'smooth']) {
    const path = fileURLToPath(new URL(size + '-' + variant + '-1x.png', dir));
    const crop = await page.screenshot({ ...screenshotOptions, clip, path, ...(variant === 'smooth' && { style: smoothStyle }) });
    const zoom = await page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width * 4;
      canvas.height = img.height * 4;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    }, crop.toString('base64'));
    await writeFile(new URL(size + '-' + variant + '-4x.png', dir), Buffer.from(zoom, 'base64'));
  }
}

export async function checkSurfacePaint(page, { size, origin, previews, checkTextContrast }) {
  const dir = new URL('graphite-ballet/', previews);
  await mkdir(dir, { recursive: true });
  const measures = [];
  for (const { name, route, ready, fields, labels } of pages) {
    await page.goto(origin + '/' + route);
    await page.locator(ready).first().waitFor();
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      await document.fonts.ready;
      const visible = [...document.images].filter(img => img.getBoundingClientRect().top < innerHeight);
      await Promise.all(visible.map(img => img.decode()));
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' width');
    const save = (suffix, options = {}) => page.screenshot({ ...screenshotOptions, ...options,
      path: fileURLToPath(new URL(name + '-' + size + suffix + '.png', dir)) });
    await save('');
    if (name === 'event' && size === 'mobile') await save('-full', { fullPage: true });
    if (name === 'landing') await cropPair(page, dir, size);
    const surfaces = [];
    for (const selector of fields) surfaces.push(await checkField(page, selector));
    if (name === 'landing') surfaces.push(await checkField(page, '.lp-hero', '.lp-art-stage'));
    const text = [];
    for (const selector of labels) {
      const ratio = await checkTextContrast(page.locator(selector).first());
      text.push({ selector, contrast: +ratio.toFixed(2) });
    }
    await page.emulateMedia({ forcedColors: 'active' });
    for (const selector of fields)
      assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el).backgroundImage), 'none');
    assert.equal(await page.locator('.room-light').evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    if (name === 'calendar') await save('-forced');
    await page.emulateMedia({ forcedColors: 'none' });
    measures.push({ name, surfaces, text });
    console.log('PASS painted backgrounds, grain, contrast and forced colors:', size, name);
  }
  await writeFile(new URL(size + '-measurements.json', dir), JSON.stringify(measures, null, 2) + '\n');
}
