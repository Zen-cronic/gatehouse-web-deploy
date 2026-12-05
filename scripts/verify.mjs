import { catalog } from '../public/catalog.js';
import { catalogIds } from '../public/catalog-ids.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
const origin = 'http://127.0.0.1:18480';
const out = resolve('previews');
const page = await browser.newPage({
  viewport: { width: 1440, height: 960 },
  deviceScaleFactor: 1,
  reducedMotion: 'reduce',
});
const errors = [];
page.on('pageerror', () => errors.push('browser error'));
const sheetFont = (await readFile(resolve('public/fonts/archivo.woff2'))).toString('base64');
const face =
  '<style>@font-face{font-family:Archivo;src:url(data:font/woff2;base64,' +
  sheetFont +
  ') format("woff2");font-weight:100 900}</style>';
const flowShots = [];
async function board(name, labels, images, cols, w, h, format = 'png') {
  const sheet = await browser.newPage({
    viewport: {
      width: cols * (w + 16) + 16,
      height: Math.ceil(images.length / cols) * (h + 47) + 12,
    },
    deviceScaleFactor: 1,
  });
  const panels = images
    .map(
      (img, i) =>
        '<section><b>' +
        labels[i] +
        '</b><img width="' +
        w +
        '" height="' +
        h +
        '" src="data:image/' +
        format +
        ';base64,' +
        img +
        '"></section>',
    )
    .join('');
  await sheet.setContent(
    face +
      '<style>*{box-sizing:border-box}body{display:grid;grid-template-columns:repeat(' +
      cols +
      ',' +
      w +
      'px);gap:14px 16px;padding:12px 16px;margin:0;background:#e7ebe5;color:#172b28;font:600 16px Archivo}b{display:block;padding-bottom:8px}img{display:block;object-fit:contain;background:#d2dbd3}</style>' +
      panels,
  );
  await sheet.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((img) => img.decode()));
  });
  await sheet.screenshot({ path: out + '/' + name + '.png' });
  await sheet.close();
}
async function capturePhoneState() {
  const original = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
  flowShots.push((await page.screenshot()).toString('base64'));
  await page.setViewportSize(original);
}
async function flowSheet() {
  const labels = [
    'Discover an event',
    'Reserve two tickets',
    'Confirm test payment',
    'Open My tickets',
  ];
  const sizes = { width: 278, height: 604 };
  const sheet = await browser.newPage({
    viewport: { width: 1192, height: 659 },
    deviceScaleFactor: 1,
  });
  const panels = flowShots.map(
    (image, index) =>
      '<div><p>' +
      labels[index] +
      '</p><img width="' +
      sizes.width +
      '" src="data:image/png;base64,' +
      image +
      '"></div>',
  );
  await sheet.setContent(
    face +
      '<style>*{box-sizing:border-box}body{margin:0;padding:14px 16px;display:grid;grid-template-columns:repeat(4,278px);gap:16px;background:#e4e8e6;color:#15251f;font:600 16px Archivo}p{margin:0 0 9px}img{display:block}</style>' +
      panels.join(''),
  );
  await sheet.evaluate(async () => Promise.all([...document.images].map((img) => img.decode())));
  await sheet.evaluate(() => document.fonts.ready);
  await sheet.screenshot({ path: out + '/booking-flow.png' });
  await sheet.close();
}
async function capture(name) {
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator('main img')
    .evaluateAll((imgs) => Promise.all(imgs.map((img) => img.decode().catch(() => {}))));
  await page.waitForTimeout(90);
  await page.screenshot({ path: out + '/' + name + '.png' });
}
async function readScreen(heading) {
  await page.getByRole('heading', { name: heading, exact: true }).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}
try {
  for (const [size, width, height] of [
    ['desktop', 1440, 960],
    ['mobile', 375, 812],
  ]) {
    await page.setViewportSize({ width, height });
    for (const look of ['poster', 'calendar']) {
      await page.goto(origin + '/?look=' + look);
      await readScreen('Discover events');
      await capture(look + '-' + size);
    }
  }
  for (const [size, w, h] of [
    ['desktop', 720, 480],
    ['mobile', 300, 650],
  ]) {
    const imgs = await Promise.all(
      ['poster', 'calendar'].map(async (look) =>
        (await readFile(out + '/' + look + '-' + size + '.png')).toString('base64'),
      ),
    );
    const sheet = await browser.newPage({
      viewport: { width: w * 2 + 48, height: h + 68 },
      deviceScaleFactor: 1,
    });
    await sheet.setContent(
      face +
        '<body style="margin:0;background:#e4e7e5;color:#152420;display:flex;gap:16px;padding:16px;font:600 16px Archivo">' +
        imgs
          .map(
            (img, i) =>
              '<div><div style="margin-bottom:10px">' +
              (i ? 'Calendar' : 'Poster') +
              '</div><img width="' +
              w +
              '" src="data:image/png;base64,' +
              img +
              '"></div>',
          )
          .join('') +
        '</body>',
    );
    await sheet.locator('img').first().waitFor();
    await sheet.evaluate(() => document.fonts.ready);
    await sheet.screenshot({ path: out + '/comparison-' + size + '.png' });
    await sheet.close();
    const versions = [
      'before-cover-redesign/poster-',
      'poster-',
      'before-cover-redesign/calendar-',
      'calendar-',
    ];
    const images = await Promise.all(
      versions.map(async (path) =>
        (await readFile(out + '/' + path + size + '.png')).toString('base64'),
      ),
    );
    await board(
      'before-after-' + size,
      ['Earlier Poster', 'Current Poster', 'Earlier Calendar', 'Current Calendar'],
      images,
      2,
      size === 'desktop' ? 650 : 270,
      size === 'desktop' ? 433 : 585,
    );
  }
  const artNames = catalog.map(record => record.art);
  const art = await Promise.all(
    artNames.map(async (name) =>
      (await readFile(resolve('public/posters/' + name + '.webp'))).toString('base64'),
    ),
  );
  await board(
    'event-covers',
    catalog.map(record => record.title),
    art,
    4,
    330,
    220,
    'webp',
  );
  for (const [size,width,height] of [['desktop',1440,960],['mobile',375,812]]) {
    await page.setViewportSize({width,height});
    for (const look of ['poster','calendar']) {
      await page.goto(origin+'/?look='+look+'#/');await readScreen('Discover events');
      const shots=[];
      for(const event of catalog){
        const id=catalogIds[event.art];
        assert.ok(id,'Catalog ID for '+event.title);
        const href='#/event/'+id;
        const row=page.locator('a.listrow[href="'+href+'"]');
        const primary=page.locator('.feature').filter({has:page.getByRole('heading',{name:event.title,exact:true})});
        const target=await row.count()?row:primary;
        await target.waitFor();
        const photo=target.locator('img');
        await photo.evaluate(img=>img.decode());
        assert.equal(await photo.getAttribute('src'),'/posters/'+event.art+'.webp');
        shots.push((await target.screenshot()).toString('base64'));
      }
      const contact=await browser.newPage({viewport:{width:size==='desktop'?1264:786,height:120},deviceScaleFactor:1});
      const labels=catalog.map((e,i)=>{
        const bytes=Buffer.from(shots[i],'base64'), column=size==='desktop'?609:370;
        const height=Math.round(column*bytes.readUInt32BE(20)/bytes.readUInt32BE(16));
        return '<section><div>'+e.title+'</div><img width="'+column+'" height="'+height+'" src="data:image/png;base64,'+shots[i]+'"></section>';
      }).join('');
      await contact.setContent(face+'<style>*{box-sizing:border-box}body{margin:0;background:#e0e6e1;color:#182923;padding:14px;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:auto;gap:10px 18px;font:600 15px Archivo}section{display:block}section div{margin-bottom:4px}img{display:block;object-fit:contain;object-position:left top}</style>'+labels);
      await contact.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(i=>i.decode()));});
      await contact.screenshot({path:out+'/catalog-'+look+'-'+size+'.png',fullPage:true});await contact.close();
      if(look==='calendar' && catalog.length>4){
        await page.getByRole('button',{name:'Covers 5–8'}).click();
        for (const e of catalog.slice(4))assert.ok(await page.locator('.film-frames a[href="#/event/'+catalogIds[e.art]+'"]').count(),e.title);
        await capture('calendar-second-reel-'+size);
      }
    }
  }
  console.log('PASS desktop and mobile discovery options, no horizontal overflow.');
  if (process.argv.includes('--options-only')) process.exitCode = 0;
  else {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '/?look=poster#/');
    await readScreen('Discover events');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator(':focus').innerText(), 'Skip to events');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator(':focus').getAttribute('id'), 'content');
    await page.getByRole('button', { name: 'Calendar', exact: true }).click();
    await page.goBack();
    await page.getByRole('button', { name: 'Poster', exact: true, pressed: true }).waitFor();
    await page.getByRole('button', { name: 'Film', exact: true }).click();
    await readScreen('Afterimage: Short Films');
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByRole('link', { name: 'View event', exact: true }).click();
    await readScreen('Side A, Side B');
    await capture('event-desktop');
    await page.getByRole('button', { name: 'Add one General admission ticket' }).click();
    assert.equal(await page.locator('output').innerText(), '2');
    await page.getByRole('button', { name: 'Reserve tickets', exact: true }).click();
    await readScreen('Confirm your booking');
    assert.match(await page.locator('.total').innerText(), /\$36/);
    flowShots.push((await readFile(out + '/poster-mobile.png')).toString('base64'));
    await capture('reservation-desktop');
    await capturePhoneState();
    await page.getByRole('button', { name: 'Confirm test payment' }).click();
    await readScreen('Your tickets are ready');
    await capture('receipt-desktop');
    await capturePhoneState();
    await page.getByRole('link', { name: 'View my tickets' }).click();
    await readScreen('My tickets');
    assert.match(await page.locator('main').innerText(), /2 × General admission/);
    await page.reload();
    await readScreen('My tickets');
    await capture('wallet-desktop');
    await page.setViewportSize({ width: 375, height: 812 });
    await readScreen('My tickets');
    await capture('wallet-mobile');
    flowShots.push((await readFile(out + '/wallet-mobile.png')).toString('base64'));
    await flowSheet();
    await page.getByRole('link', { name: 'View booking' }).first().click();
    await readScreen('Your tickets are ready');
    await page.getByRole('link', { name: 'View my tickets' }).click();
    await readScreen('My tickets');
    await page.getByRole('link', { name: 'Discover', exact: true }).click();
    await readScreen('Discover events');
    await page.getByRole('link', { name: 'View event', exact: true }).click();
    await readScreen('Side A, Side B');
    await capture('event-mobile');
    await page.getByRole('button', { name: 'Reserve tickets', exact: true }).click();
    await readScreen('Confirm your booking');
    await capture('reservation-mobile');
    await page.getByRole('button', { name: 'Cancel reservation', exact: true }).click();
    await readScreen('Reservation cancelled');
    await page.getByRole('link', { name: 'Discover', exact: true }).click();
    await readScreen('Discover events');
    await page.getByRole('link', { name: /Small Press Saturday/ }).click();
    await readScreen('Small Press Saturday');
    await page.getByRole('button', { name: 'Get tickets', exact: true }).click();
    await readScreen('Your tickets are ready');
    await capture('receipt-mobile');
    await page.getByRole('link', { name: 'View my tickets' }).click();
    await readScreen('My tickets');
    assert.match(await page.locator('main').innerText(), /1 × General admission/);
    const wallet = await page.evaluate(async () => {const {localFetch}=await import('/browser-request.js');return (await localFetch('/local/wallet')).json();});
    assert.equal(wallet.tickets.length, 3);
    assert.equal(wallet.orders.filter((o) => o.status === 'cancelled').length, 1);
    assert.equal(JSON.stringify(wallet).includes('holder_email'), false);
    assert.equal(JSON.stringify(wallet).includes('"code":'), false);
    await page.getByRole('link', { name: 'Discover', exact: true }).click();
    await readScreen('Discover events');
    await page.getByRole('button', { name: 'Calendar', exact: true }).click();
    await page.getByRole('link', { name: 'View Afterimage: Short Films', exact: true }).click();
    await readScreen('Afterimage: Short Films');
    await page.getByRole('button', { name: 'Reserve tickets', exact: true }).click();
    await readScreen('Confirm your booking');
    await page.getByRole('button', { name: 'Confirm test payment' }).click();
    await readScreen('Your tickets are ready');
    await capture('calendar-receipt-mobile');
    assert.equal(new URL(page.url()).searchParams.get('look'), 'calendar');
    await page.getByRole('link', { name: 'View my tickets' }).click();
    await readScreen('My tickets');
    assert.match(await page.locator('main').innerText(), /Afterimage: Short Films/);
    await capture('calendar-wallet-mobile');
    const paidId = wallet.orders.find((o) => o.status === 'paid').id;
    await page.goto(origin + '/#/order/' + paidId);
    await readScreen('Your tickets are ready');
    assert.equal(
      await page.locator('.ticket-slip').evaluate((el) => getComputedStyle(el).animationName),
      'none',
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.match(
      await page.locator('.ticket-slip').evaluate((el) => getComputedStyle(el).animationName),
      /issue-ticket/,
    );
    await page.getByRole('link', { name: 'Discover', exact: true }).click();
    await readScreen('Discover events');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(180);
    for (const [look, target, name] of [
      ['poster', '.feature>.poster', 'groove-light'],
      ['calendar', '.calendar-reel', 'feed-film'],
    ]) {
      await page.goto(origin + '/?look=' + look);
      await readScreen('Discover events');
      const surface = page.locator(target);
      await surface
        .locator('img')
        .first()
        .evaluate((img) => img.decode());
      const phase = () =>
        surface.evaluate(
          (el, name) =>
            el.getAnimations({ subtree: true }).find((x) => x.animationName === name)?.currentTime,
          name,
        );
      const start = await phase();
      await page.waitForTimeout(90);
      assert.ok((await phase()) > start);
      const captureFrame = async (ms, label) => {
        await surface.evaluate(
          (el, data) => {
            const animations = el.getAnimations({ subtree: true });
            for (const anim of animations) {
              anim.pause();
              anim.currentTime = data.ms;
            }
          },
          { ms },
        );
        return surface.screenshot({ path: out + '/' + look + '-motion-' + label + '.png' });
      };
      const early = await captureFrame(80, 'early');
      const lit = await captureFrame(850, 'lit');
      assert.notDeepEqual(early, lit);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await phase(), undefined);
      const still = await surface.screenshot();
      await page.waitForTimeout(160);
      assert.deepEqual(still, await surface.screenshot());
      if (look === 'poster') await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
    const controls = await page.locator('.view-switch button').first().boundingBox();
    assert.ok(controls.height >= 44);
    console.log(
      'PASS both native hero animations advance and render distinct frames, both reduced-motion heroes stay static, ticket reveal preference and mobile layout switch targets.',
    );
    const fresh = await browser.newPage();
    await fresh.goto(origin + '/#/tickets');
    await fresh.getByText('You haven’t booked any tickets yet.').waitFor();
    await fresh.close();
    assert.equal(errors.length, 0);
    console.log(
      'PASS keyboard entry, category selection, ticket quantity, paid booking, cancellation, free booking, backend wallet count, refresh, guest isolation and reduced-motion mobile. No uncaught browser errors.',
    );
  }
} finally {
  await browser.close();
}
