import { catalogIds } from '../public/catalog-ids.js';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
const page = await browser.newPage({ deviceScaleFactor: 1, reducedMotion: 'reduce' });
const decoder = await browser.newPage();
const discoveryLabels = [
  '.intro h1',
  '.location',
  'nav [data-nav="events"]',
  'nav [data-nav="tickets"]',
  '.view-switch [aria-pressed=false]',
  '.filter[aria-pressed=false]',
];

async function measure(state, width, selectors) {
  const samples = await page.evaluate((selectors) => {
    return selectors.flatMap((selector) => {
      const el = document.querySelector(selector);
      const range = document.createRange();
      range.selectNodeContents(el);
      const rect = range.getBoundingClientRect(),
        style = getComputedStyle(el);
      const sample = {
        selector,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        color: style.color,
        min: parseFloat(style.fontSize) >= 24 ? 3 : 4.5,
      };
      el.style.color = 'transparent';
      return rect.top >= 0 && rect.bottom < innerHeight && rect.right <= innerWidth ? [sample] : [];
    });
  }, selectors);
  const png = (await page.screenshot()).toString('base64');
  const results = await decoder.evaluate(
    async ({ png, samples }) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const c = document.createElement('canvas');
      c.width = image.width;
      c.height = image.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const lum = (rgb) =>
        rgb
          .map((n) => n / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
      return samples.map((s) => {
        const fg = lum(
          s.color
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map(Number),
        );
        let min = 100;
        for (const fx of [0.05, 0.25, 0.5, 0.75, 0.95])
          for (const fy of [0.15, 0.5, 0.85]) {
            const x = Math.floor(s.left + (s.right - s.left) * fx),
              y = Math.floor(s.top + (s.bottom - s.top) * fy);
            const bg = lum(Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3));
            min = Math.min(min, (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05));
          }
        return { selector: s.selector, ratio: +min.toFixed(2), pass: min >= s.min };
      });
    },
    { png, samples },
  );
  console.log(state, width, JSON.stringify(results));
  if (results.some((r) => !r.pass)) process.exitCode = 1;
}
try {
  for (const [width, height] of [
    [1440, 960],
    [375, 812],
    [320, 740],
  ]) {
    await page.setViewportSize({ width, height });
    for (const look of ['poster', 'calendar']) {
      await page.goto('http://127.0.0.1:18480/?look=' + look);
      await page.getByRole('heading', { name: 'Discover events' }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await measure(look + ' discovery', width, discoveryLabels);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
    }
    const receipt = {
      id: 'contrast-order',
      event_id: 'contrast-film',
      status: 'paid',
      total_cents: 1600,
      items: [{ quantity: 1, ticket_type_id: 'contrast-admit' }],
    };
    const film = {
      id: 'contrast-film',
      title: 'Afterimage: Short Films',
      starts_at: '2030-12-10T18:00:00Z',
      timezone: 'America/Toronto',
    };
    const fixture = {
      session: { guest: 'contrast-fixture' },
      'orders/contrast-order': { order: receipt },
      'events/contrast-film': {
        event: film,
        tickets: [{ id: 'contrast-admit', name: 'Admission' }],
      },
      wallet: {
        tickets: [
          {
            order_id: 'contrast-order',
            event_id: 'contrast-film',
            ticket_type_id: 'contrast-admit',
            status: 'valid',
          },
        ],
        orders: [receipt],
      },
    };
    await page.route('**/local/**', (r) =>
      r.fulfill({ json: fixture[new URL(r.request().url()).pathname.slice(7)] }),
    );
    for (const [theme, hash, labels] of [
      ['calendar', '/order/contrast-order', ['.back']],
      ['calendar', '/tickets', ['.wallet .note']],
      ['poster', '/tickets', ['.wallet-line .date', '.wallet-line .status']],
    ]) {
      film.title = theme === 'poster' ? 'Side A, Side B' : 'Afterimage: Short Films';
      film.id = theme === 'poster' ? catalogIds.record : catalogIds.film;
      receipt.event_id = film.id;
      fixture.wallet.tickets[0].event_id = film.id;
      fixture['events/' + film.id] = fixture['events/contrast-film'];
      await page.goto('http://127.0.0.1:18480/?look=' + theme + '#' + hash);
      await page.waitForSelector(
        theme === 'poster' ? '[data-cover="record"] img' : '[data-cover="film"] img',
      );
      await page.evaluate(() => document.fonts.ready);
      await measure(theme + ' ' + hash, width, labels);
    }
    await page.unroute('**/local/**');
  }
} finally {
  await browser.close();
}
