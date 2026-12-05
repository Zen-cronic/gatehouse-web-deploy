import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const captures = await mkdtemp(join(tmpdir(), 'gatehouse-cover-frames-'));
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
try {
  const pages = [];
  for (const theme of ['poster', 'calendar']) {
    const page = await browser.newPage({
      viewport: { width: 375, height: 650 },
      deviceScaleFactor: 1,
      reducedMotion: 'no-preference',
    });
    await page.goto('http://127.0.0.1:18480/?look=' + theme);
    await page.getByRole('heading', { name: 'Discover events' }).waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => img.decode()));
    });
    pages.push(page);
  }
  const board = await browser.newPage({
    viewport: { width: 766, height: 650 },
    deviceScaleFactor: 1,
  });
  await board.setContent(
    '<style>body{display:flex;gap:16px;background:#cad5cf;margin:0}img{width:375px;height:650px}</style><img alt=""><img alt="">',
  );
  for (let frame = 0; frame < 48; frame++) {
    const ms = Math.min(2700, (frame * 1000) / 16);
    const shots = await Promise.all(
      pages.map(async (page) => {
        await page.evaluate((ms) => {
          for (const anim of document.getAnimations()) {
            anim.pause();
            anim.currentTime = ms;
          }
        }, ms);
        return (await page.screenshot()).toString('base64');
      }),
    );
    await board.evaluate(async (shots) => {
      const images = [...document.images];
      await Promise.all(
        images.map(async (img, i) => {
          img.src = 'data:image/png;base64,' + shots[i];
          await img.decode();
        }),
      );
    }, shots);
    const bytes = await board.screenshot();
    await writeFile(join(captures, 'frame-' + String(frame).padStart(4, '0') + '.png'), bytes);
  }
  const result = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-framerate',
      '16',
      '-i',
      join(captures, 'frame-%04d.png'),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '18',
      '-movflags',
      '+faststart',
      resolve('previews/hero-motion.mp4'),
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw Error(result.stderr || 'Video encoding failed');
  console.log(
    'Captured 48 browser-rendered frames of both native hero animations at 16 frames per second.',
  );
} finally {
  await browser.close();
  await rm(captures, { recursive: true, force: true });
}
