import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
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
const cap = await mkdtemp(join(tmpdir(), 'gatehouse-landing-'));
try {
  const page = await browser.newPage({
    viewport: { width: 1080, height: 720 },
    deviceScaleFactor: 1,
    reducedMotion: 'no-preference',
  });
  await page.goto('http://127.0.0.1:18480/');
  await page.getByRole('heading', { name: 'Go out in Toronto.' }).waitFor();
  await page.locator('.lp-entry').first().waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.querySelectorAll('.lp img')].map((el) => el.decode()),
    );
  });
  for (let frame = 0; frame < 64; frame++) {
    await page.evaluate(async (n) => {
      const scroll = n / 63;
      window.scrollTo({
        top: Math.round(scroll * scroll * 560),
        behavior: 'instant',
      });
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    }, frame);
    const file = join(cap, 'frame-' + String(frame).padStart(3, '0') + '.png');
    await writeFile(file, await page.screenshot());
  }
  const output = resolve('previews/landing-motion.mp4');
  const encoded = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-framerate',
      '16',
      '-i',
      join(cap, 'frame-%03d.png'),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '19',
      '-movflags',
      '+faststart',
      output,
    ],
    { encoding: 'utf8' },
  );
  if (encoded.status !== 0) throw Error(encoded.stderr || 'Encoding failed');
  console.log(
    'Captured 64 scroll-driven orbit frames at 1080 x 720. ' + output,
  );
} finally {
  await browser.close();
  await rm(cap, { recursive: true, force: true });
}
