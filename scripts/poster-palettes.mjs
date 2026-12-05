import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
const css = await readFile('public/poster.css', 'utf8');
const alternate = `body[data-look='poster'][data-surface] {--bg:#211f20;--wash:#403838;--ink:#fff6e7;--muted:#e6d4ca;--rule:#817570;--accent:#ff8c72;--deep:#322c2c;--deep-end:#171719;--halo:#71483c;--metal:#ffb89a;--stage:#814538;--spot:#625049;--feature:#413433;--feature-edge:#77625c;}`;
const font = (await readFile('public/fonts/archivo.woff2')).toString('base64');
try {
  for (const [size, width, height] of [
    ['desktop', 1440, 960],
    ['mobile', 375, 812],
  ]) {
    const captures = [];
    for (const [name, stylesheet] of [
      ['previous', ''],
      ['midnight', css],
      ['charcoal', css + alternate],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      await page.route('**/poster.css', (route) =>
        route.fulfill({ contentType: 'text/css', body: stylesheet }),
      );
      await page.goto('http://127.0.0.1:18480/?look=poster#/');
      await page.getByRole('heading', { name: 'Side A, Side B', exact: true }).waitFor();
      if (!(await page.locator('link[href="/poster.css"]').count()))
        await page.evaluate(() => {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '/poster.css';
          document.head.append(link);
        });
      await page.waitForFunction(() =>
        [...document.styleSheets].some((s) => s.href?.endsWith('/poster.css')),
      );
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          [...document.images].filter((i) => i.complete).map((i) => i.decode().catch(() => {})),
        );
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      captures.push(
        (
          await page.screenshot({
            path: resolve('previews', 'poster-' + name + '-' + size + '.png'),
          })
        ).toString('base64'),
      );
      await page.close();
    }
    const cell = size === 'desktop' ? 528 : 280;
    const sheet = await browser.newPage({
      viewport: { width: cell * 3 + 64, height: Math.round((cell * height) / width) + 76 },
    });
    const names = ['Previous green', 'Midnight blue and tangerine', 'Charcoal and vermilion'];
    await sheet.setContent(
      '<style>@font-face{font-family:Archivo;src:url(data:font/woff2;base64,' +
        font +
        ')}*{box-sizing:border-box}body{margin:0;background:#e9e4dc;color:#211e1e;display:flex;gap:16px;padding:16px;font:650 16px Archivo}section{width:' +
        cell +
        'px}p{margin:0 0 10px}img{width:100%;display:block}</style>' +
        captures
          .map(
            (img, i) =>
              '<section><p>' +
              names[i] +
              '</p><img src="data:image/png;base64,' +
              img +
              '"></section>',
          )
          .join(''),
    );
    await sheet.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.decode()));
    });
    await sheet.screenshot({
      path: resolve('previews', 'poster-palette-options-' + size + '.png'),
    });
    await sheet.close();
  }
} finally {
  await browser.close();
}
