import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
const root = 'http://127.0.0.1:18480/';
const add = async (width = 1440) => {
  const c = await browser.newContext({
    viewport: { width, height: width > 400 ? 960 : 812 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  return c.newPage();
};
const host = await add(),
  first = await add(375),
  next = await add(375);
const wait = (p, h) =>
  p.getByRole('heading', { name: h, exact: true }).first().waitFor({ timeout: 10000 });
const click = (p, h) => p.getByRole('button', { name: h, exact: true }).first().click();
const follow = (p, h) => p.getByRole('link', { name: h, exact: true }).first().click();
const go = (p, hash, look = 'calendar') => p.goto(root + '?look=' + look + '#' + hash);
const fill = (p, n, v) =>
  p
    .locator('[name="' + n + '"]:visible')
    .first()
    .fill(v);
const act = (p, a) => p.locator('form[data-work-form="' + a + '"]');
const saved = (p, t) =>
  p.locator('#workspace-message').filter({ hasText: t }).waitFor({ timeout: 9000 });
const snap = async (p, n) => {
  await p.evaluate(() => document.fonts.ready);
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    n + ' overflows',
  );
  await p.screenshot({ path: resolve('previews', n + '.png') });
  if(n.endsWith('-desktop')){
    const previous=p.viewportSize();await p.setViewportSize({width:375,height:812});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow '+n);
    await p.screenshot({path:resolve('previews',n.replace('-desktop','-mobile')+'.png')});await p.setViewportSize(previous);
  }
};
const errors = [];
[host, first, next].forEach((p) =>
  p.on('pageerror', (e) => errors.push(e.name + ': ' + e.message)),
);
const cleanEmail = 'print-' + randomUUID().slice(0, 8) + '@gatehouse.invalid';
try {
  await go(host, '/host');
  await click(host, 'Try as owner');
  await wait(host, 'Gatehouse Studio');
  const base = new URL(host.url()).hash.slice(1);
  const seeded = await host.locator('.desk-hero a').getAttribute('href');
  await go(host, base + '/events/new');
  await host.getByLabel('Event title', { exact: true }).waitFor();
  await snap(host, 'host-create-desktop');
  const future = new Date(Date.now() + 92 * 86400000).toISOString().slice(0, 10);
  await fill(host, 'title', 'Print room walk-through');
  await fill(
    host,
    'description',
    'Visit the print table, then see a short-run poster come off the press.',
  );
  await fill(host, 'starts_at_local', future + 'T18:00');
  await fill(host, 'ends_at_local', future + 'T20:00');
  await click(host, 'Create draft');
  await wait(host, 'Print room walk-through');
  const eventPath = new URL(host.url()).hash.slice(1),
    eid = eventPath.split('/').at(-1);
  let f = act(host, 'event-ticket-create');
  await f.locator('[name=name]').fill('Studio admission');
  await f.locator('[name=price]').fill('12.50');
  await f.locator('[name=quantity]').fill('1');
  await f.locator('[name=max_per_order]').fill('1');
  await f.getByRole('button').click();
  await saved(host, 'Ticket type added');
  await click(host, 'Publish event');
  await saved(host, 'Event published');
  await fill(host, 'description', 'Meet the printer and see the poster press in action.');
  await click(host, 'Save event details');
  await saved(host, 'Event details saved');
  const rgba = await host.evaluate(async () => {
    const im = new Image();
    im.src = '/posters/press.webp';
    await im.decode();
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 320;
    c.getContext('2d').drawImage(im, 0, 0, 480, 320);
    return c.toDataURL('image/jpeg').split(',')[1];
  });
  await act(host, 'event-cover')
    .locator('input[type=file]')
    .setInputFiles({
      name: 'studio-cover.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(rgba, 'base64'),
    });
  await act(host, 'event-cover').locator('button[type=submit]').click();
  await saved(host, 'Event cover saved');
  await snap(host, 'host-event-detail-desktop');
  await host.setViewportSize({ width: 375, height: 812 });
  await snap(host, 'host-event-detail-mobile');
  await host.setViewportSize({ width: 1440, height: 960 });
  await go(first, '/', 'poster');await wait(first,'Discover events');
  await first.locator('a.listrow').filter({hasText:'Print room walk-through'}).filter({has:first.locator('img[src*="'+eid+'"]')}).first().click();
  await wait(first, 'Print room walk-through');
  await click(first, 'Reserve tickets');
  await wait(first, 'Confirm your booking');
  await go(next,'/tickets');await wait(next,'My tickets');
  const buyerEmail='boxoffice-'+randomUUID().slice(0,8)+'@gatehouse.invalid';
  const buyerPassword=randomUUID()+'n';
  await go(next,'/signup');await wait(next,'Create an account');
  await fill(next,'name','Print room guest');await fill(next,'email',buyerEmail);await fill(next,'password',buyerPassword);
  await click(next,'Create account');await wait(next,'Your account');
  await go(next, '/event/' + eid);
  await wait(next, 'Print room walk-through');
  await follow(next, 'Ticket waitlist');
  await wait(next, 'Ticket waitlist');
  await click(next, 'Join waitlist');
  await saved(next, 'Your place is saved');
  await snap(next, 'attendee-waitlist-mobile');
  await click(next, 'Leave waitlist');
  await saved(next, 'You left the waitlist');
  await click(next, 'Join waitlist');
  await saved(next, 'Your place is saved');
  await next.context().clearCookies({name:'gatehouse_session_18480'});
  await go(next,'/orders');await wait(next,'Sign in to reopen your bookings');
  await follow(next,'Sign in');await wait(next,'Sign in');await fill(next,'email',buyerEmail);await fill(next,'password',buyerPassword);await click(next,'Sign in');await wait(next,'Your account');
  await go(next,'/orders');await wait(next,'My orders');await next.getByRole('heading',{name:'Saved waitlists'}).waitFor();
  await next.getByRole('link',{name:/Print room walk-through.*Check your place/}).click();await wait(next,'Ticket waitlist');
  await click(first, 'Cancel reservation');
  await wait(first, 'Reservation cancelled');
  await click(next, 'Check my place');
  await next.getByRole('link', { name: 'View my orders', exact: true }).waitFor({ timeout: 8000 });
  await snap(next, 'attendee-promotion-mobile');
  await follow(next, 'View my orders');
  await next.locator('.desk-row').filter({hasText:'On hold'}).first().click();
  await wait(next, 'Confirm your booking');
  await next.locator('summary').filter({hasText:'Test payment options'}).click();await next.locator('#payment-outcome').selectOption('decline');
  await click(next,'Confirm test payment');await next.getByText('The test payment was declined.',{exact:false}).waitFor();
  await click(next, 'Confirm test payment');
  await wait(next, 'Your tickets are ready');
  await click(next, 'Show entry codes');
  await next.locator('.admission-code code').first().waitFor();
  const ticketCode = await next.locator('.admission-code code').first().textContent();
  await click(next, 'Hide entry codes');
  assert.equal(await next.locator('.admission-code').count(), 0);
  await go(host, eventPath + '/door');
  await wait(host, 'Attendees & check-in');
  await fill(host, 'code', ticketCode);
  await click(host, 'Check in');
  await saved(host, 'Checked in');
  await host.waitForFunction(()=>document.activeElement?.name==='code');
  await snap(host, 'host-door-desktop');
  await next.reload();await wait(next,'Your visit is recorded');assert.equal(await next.getByRole('button',{name:'Show entry codes'}).count(),0);assert.equal(await next.locator('.ticket-stub strong').textContent(),'0');
  await go(host, eventPath);
  await wait(host, 'Print room walk-through');
  await host.locator('summary').filter({ hasText: 'Studio admission' }).first().click();
  f = act(host, 'event-ticket-update');
  await f.locator('[name=quantity]').fill('4');
  await f.getByRole('button').click();
  await saved(host, 'Ticket type saved');
  await go(host, eventPath + '/door');
  await wait(host, 'Attendees & check-in');
  await host.getByText('Import complimentary tickets', { exact: true }).click();
  await act(host, 'event-import')
    .locator('input[type=file]')
    .setInputFiles({
      name: 'door.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'email,name,ticket_type\n' +
          cleanEmail +
          ',Print volunteer,Studio admission\ninvalid,Skipped guest,Studio admission\n',
      ),
    });
  await click(host, 'Import CSV');
  await saved(host, '1 ticket imported');
  await host.getByText('Skipped CSV rows', { exact: true }).waitFor();
  await fill(host, 'q', 'Print volunteer');
  await click(host, 'Search attendees');
  await host.getByText('Print volunteer', { exact: true }).waitFor();
  const download=host.waitForEvent('download');await click(host,'Export attendees CSV');const result=await download;
  const csv=(await import('node:fs/promises')).readFile;const contents=await csv(await result.path(),'utf8');
  assert.ok(contents.includes('Print volunteer')&&contents.includes('ticket_id'));
  await host.setViewportSize({ width: 375, height: 812 });
  await wait(host,'Attendees & check-in');await host.getByText('Attendee CSV ready.',{exact:true}).waitFor();
  await snap(host, 'host-export-mobile');
  await host.setViewportSize({ width: 1440, height: 960 });
  await go(host, base + '/orders');
  await wait(host, 'Orders');
  await host.getByRole('link', { name: /Studio open house/ }).click();
  await host.getByRole('heading', { name: 'Refund tickets' }).waitFor();
  const refund = act(host, 'host-refund');
  await refund.locator('input[name=ticket_ids]').first().check();
  await refund.locator('input[name=confirm]').check();
  await refund.getByRole('button').click();
  await saved(host, 'Refund recorded');
  await snap(host, 'host-refund-desktop');
  await go(host, base + '/ledger');
  await wait(host, 'Ledger');
  await host.getByText('Ticket refund', { exact: true }).waitFor();
  await snap(host, 'host-ledger-refund-desktop');
  await go(host, eventPath);
  await wait(host, 'Print room walk-through');
  await host.locator('summary').filter({ hasText: 'Cancel event' }).click();
  await act(host, 'event-cancel').locator('[name=confirm]').check();
  await click(host, 'Confirm cancellation');
  await saved(host, 'Event cancelled');
  await go(host, base + '/teams');
  await wait(host, 'Teams');
  await snap(host, 'host-teams-desktop');
  await host.getByText('Create a root team', { exact: true }).click();
  await act(host, 'team-create').locator('input[name=name]').fill('Print room crew');
  await act(host, 'team-create').getByRole('button').click();
  await host.getByText('Print room crew', { exact: true }).first().waitFor();
  await snap(host, 'host-team-detail-desktop');
  await host.setViewportSize({ width: 375, height: 812 });
  await snap(host, 'host-team-detail-mobile');
  assert.deepEqual(errors, []);
  console.log(
    'PASS live event creation, edit, ticket pricing and sales, cover upload, publish, cancelled hold, waitlist join/leave, promotion, payment, holder-only entry code reveal, check-in, CSV import, search & export, refund, ledger and event cancellation. Teams creation rendered in the current labelled mode.',
  );
} finally {
  await browser.close();
}
