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
const context = await browser.newContext({
  viewport: { width: 1440, height: 960 },
  deviceScaleFactor: 1,
  reducedMotion: 'reduce',
});
const p = await context.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(e.name + ': ' + e.message));
const wait = (name) =>
  p.getByRole('heading', { name, exact: true }).first().waitFor({ timeout: 10000 });
const click = (name) => p.getByRole('button', { name, exact: true }).first().click();
const follow = (name) => p.getByRole('link', { name, exact: true }).first().click();
const go = async (hash, look = 'calendar') => p.goto(root + '?look=' + look + '#' + hash);
async function snap(name) {
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].filter((i) => i.complete).map((i) => i.decode().catch(() => {})),
    );
  });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'horizontal overflow at ' + name,
  );
  await p.screenshot({ path: resolve('previews', name + '.png') });
  if(name.endsWith('-desktop')){
    const previous=p.viewportSize();await p.setViewportSize({width:375,height:812});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow '+name);
    await p.screenshot({path:resolve('previews',name.replace('-desktop','-mobile')+'.png')});await p.setViewportSize(previous);
  }
}
async function settleForm(name) {
  await p.getByText(name, { exact: true }).first().waitFor({ timeout: 10000 });
}
try {
  await go('/host');
  await wait('Host workspace');
  await snap('host-entry-desktop');
  await click('Try as owner');
  await wait('Gatehouse Studio');
  await snap('host-overview-desktop');
  const base = new URL(p.url()).hash.slice(1);
  await p.setViewportSize({ width: 375, height: 812 });
  await snap('host-overview-mobile');
  await p.setViewportSize({ width: 1440, height: 960 });
  await go(base,'poster');await wait('Gatehouse Studio');await snap('host-poster-desktop');
  await go(base + '/members');
  await wait('People');
  await snap('host-people-desktop');
  await go(base + '/orders');
  await wait('Orders');
  await snap('host-orders-desktop');
  await p.locator('.desk-list .desk-row[href]').first().click();
  await p.locator('.desk-metrics').waitFor();
  await snap('host-order-detail-desktop');
  await go(base + '/ledger');
  await wait('Ledger');
  await snap('host-ledger-desktop');
  await go(base + '/webhooks');
  await wait('Webhooks');
  await p.getByText('Connect a service', { exact: true }).click();
  await snap('host-webhooks-desktop');
  await go('/signup');
  await wait('Create an account');
  await snap('account-signup-desktop');
  const uid = randomUUID().slice(0, 12),
    email = 'preview-' + uid + '@gatehouse.invalid',
    password = randomUUID() + 'w';
  await p.getByLabel('Name', { exact: true }).fill('Workshop host');
  await p.getByLabel('Email', { exact: true }).fill(email);
  await p.getByLabel('Password', { exact: false }).fill(password);
  await click('Create account');
  await wait('Your account');
  await click('Sign out');
  await wait('Sign in');
  await snap('account-login-desktop');
  await p.getByLabel('Email', { exact: true }).fill(email);
  await p.getByLabel('Password', { exact: true }).fill(password);
  await click('Sign in');
  await wait('Your account');
  await go('/host/new');
  await wait('Create organization');
  await p.getByLabel('Organization name').fill('Workshop office');
  await p.getByLabel('Organization address').fill('workshop-' + uid);
  await click('Create organization');
  await wait('Workshop office');
  await snap('host-empty-desktop');
  assert.deepEqual(errors, []);
  console.log(
    'PASS live owner workspace, organizer orders and receipt details, member visibility, ledger and webhook configuration. Live signup, logout, login and organization creation passed. Desktop and mobile render within viewport.',
  );
} finally {
  await browser.close();
}
