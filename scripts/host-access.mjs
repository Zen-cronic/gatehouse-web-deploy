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
const root = 'http://127.0.0.1:18480/?look=calendar#';
const c = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
  }),
  p = await c.newPage();
const go = (hash) => p.goto(root + hash),
  wait = (n) =>
    p.getByRole('heading', { name: n, exact: true }).first().waitFor({ timeout: 10000 });
const act = (n) => p.locator('form[data-work-form="' + n + '"]:visible').first();
const saved = (s) =>
  p.locator('#workspace-message').filter({ hasText: s }).waitFor({ timeout: 10000 });
const snap = async (n) => {
  await p.evaluate(() => document.fonts.ready);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await p.screenshot({ path: resolve('previews', n + '.png') });
  if(n.endsWith('-desktop')){
    const previous=p.viewportSize();await p.setViewportSize({width:375,height:812});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow '+n);
    await p.screenshot({path:resolve('previews',n.replace('-desktop','-mobile')+'.png')});await p.setViewportSize(previous);
  }
};
try {
  const spare = await browser.newPage();
  const email = 'desk-' + randomUUID().slice(0, 12) + '@gatehouse.invalid';
  await spare.goto(root + '/signup');
  await spare.getByLabel('Name', { exact: true }).fill('Print room helper');
  await spare.getByLabel('Email').fill(email);
  await spare.getByLabel('Password').fill(randomUUID() + 'g');
  await spare.getByRole('button', { name: 'Create account' }).click();
  await spare.getByRole('heading', { name: 'Your account' }).waitFor();
  await go('/host');
  await p.getByRole('button', { name: 'Try as owner' }).click();
  await wait('Gatehouse Studio');
  const base = new URL(p.url()).hash.slice(1);
  await go(base + '/members');
  await wait('People');
  await p.getByText('Add a member', { exact: true }).click();
  await act('host-member-add').locator('[name=email]').fill(email);
  await act('host-member-add').getByRole('button').click();
  await saved('Member added');
  const member = p
    .locator('.desk-panel .desk-row')
    .filter({ hasText: 'Print room helper' })
    .locator('..');
  await member.locator('summary').click();
  await member.locator('[data-work-form=host-member-role] select').selectOption('owner');
  await member.getByRole('button', { name: 'Save role' }).click();
  await saved('Organization role updated');
  await member.locator('summary').click();
  await member.locator('[data-work-form=host-member-remove] [name=confirm]').check();
  await member.getByRole('button', { name: 'Remove member' }).click();
  await saved('Member removed');
  assert.equal(await p.getByText('Print room helper', { exact: true }).count(), 0);
  await go(base + '/events');
  await p
    .getByRole('link', { name: /Studio open house/ })
    .first()
    .click();
  await followDoor();
  async function followDoor() {
    await p.getByRole('link', { name: 'Attendees & check-in' }).click();
    await wait('Attendees & check-in');
  }
  await p.getByText('Import complimentary tickets', { exact: true }).click();
  await act('event-import')
    .locator('input[type=file]')
    .setInputFiles({
      name: 'invite.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'email,name,ticket_type\n' + email + ',Print room helper,Studio admission\n',
      ),
    });
  await act('event-import').locator('button[type=submit]').click();
  await saved('1 ticket imported');
  await spare.goto(root + '/tickets');
  await spare.getByRole('button', { name: 'Show entry codes' }).first().click();
  await spare.locator('.admission-code code').first().waitFor();
  await spare.close();
  await go(base + '/webhooks');
  await wait('Webhooks');
  await p.getByText('Connect a service', { exact: true }).click();
  await act('host-hook-add').locator('input[value="order.refunded"]').check();
  const hookResponse = p.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/webhooks'),
  );
  await act('host-hook-add').getByRole('button').click();
  const hookResult = await hookResponse;
  if (!hookResult.ok()) {
    const data = await hookResult.json();
    throw new Error(
      'Local registration ' + hookResult.status() + ' ' + (data.error?.code || data.error),
    );
  }
  await wait('Delivery history');
  const hook = new URL(p.url()).hash.slice(1);
  await go(base + '/orders');
  await wait('Orders');
  await p.locator('.desk-list a').first().click();
  await p.getByRole('heading', { name: 'Refund tickets' }).waitFor();
  await act('host-refund').locator('input[name=ticket_ids]').first().check();
  await act('host-refund').locator('input[name=confirm]').check();
  await act('host-refund').getByRole('button').click();
  await saved('Refund recorded');
  await go(hook);
  await wait('Delivery history');
  for (
    let i = 0;
    i < 12 && (await p.getByText('No delivery attempts yet', { exact: true }).count());
    i++
  ) {
    await p.waitForTimeout(600);
    await p.reload();
    await wait('Delivery history');
  }
  const delivered = await p.getByText('Delivered', { exact: true }).count(),
    rejected = await p.getByText(/^(?:Delivery failed|No response)$/).count();
  assert.ok(delivered + rejected > 0, 'expected an observed delivery attempt');
  await snap('host-webhook-deliveries-desktop');
  console.log(
    'Observed webhook result:',
    delivered ? 'Delivered' : 'Attempt recorded without successful acknowledgement',
  );
  await p.getByText('Remove webhook', { exact: true }).first().click();
  await act('host-hook-remove').locator('[name=confirm]').check();
  await act('host-hook-remove').getByRole('button').click();
  await saved('Webhook removed');
  await go('/host');
  await p.getByRole('button', { name: 'Try as staff' }).click();
  await wait('Gatehouse Studio');
  const staffBase = new URL(p.url()).hash.slice(1);
  assert.equal(staffBase, base);
  const nav = p.getByRole('navigation', { name: 'Workspace navigation' });
  assert.equal(await nav.getByRole('link', { name: 'Ledger' }).count(), 0);
  assert.equal(await nav.getByRole('link', { name: 'Webhooks' }).count(), 0);
  await go('/tickets');
  await p.getByRole('button', { name: 'Show entry codes' }).first().click();
  await p.locator('.admission-code code').first().waitFor();
  assert.equal(await p.locator('.admission-code code').count(), 1);
  const otherTab = await c.newPage();
  await otherTab.goto(root+'/host');await otherTab.getByRole('button',{name:'Try as owner'}).click();await otherTab.getByRole('heading',{name:'Gatehouse Studio',exact:true}).waitFor();
  await p.waitForFunction(()=>!document.querySelector('.admission-code code'));
  await otherTab.goto(root+'/host');await otherTab.getByRole('button',{name:'Try as staff'}).click();await otherTab.getByRole('heading',{name:'Gatehouse Studio',exact:true}).waitFor();
  await otherTab.close();
  await go(base + '/members');
  await wait('People');
  assert.equal(await p.getByText('Add a member', { exact: true }).count(), 0);
  await snap('host-staff-members-desktop');
  await go(base + '/teams');
  await wait('Teams');
  await snap('host-staff-teams-desktop');
  await go(base + '/ledger');
  await wait('Couldn’t open this page');
  console.log(
    'PASS independent account registration, owner membership add/promotion/removal, real local webhook subscribe/trigger/history/remove, staff membership display, Teams entry, forbidden finance and navigation.',
  );
} finally {
  await browser.close();
}
