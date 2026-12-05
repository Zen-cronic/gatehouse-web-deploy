import { checkSalesRegressions } from './sales-regressions.mjs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
const origin = 'http://127.0.0.1:18480/';
const event = {
  id: 'cinema',
  org_id: 'office',
  title: 'Night screening',
  description: 'An evening showing at the local cinema.',
  starts_at: '2030-12-14T02:00:00Z',
  ends_at: '2030-12-14T04:00:00Z',
  timezone: 'America/Toronto',
  status: 'published',
  tax_rate_bps: 1300,
};
const type = {
  id: 'balcony',
  name: 'Balcony',
  price_cents: 2000,
  fee_cents: 200,
  seated: true,
  max_per_order: 2,
  remaining: 2,
  quantity: 4,
};
const owner = { id: 'desk', name: 'Film desk', email: 'desk@fixture.invalid' };
const org = { id: 'office', name: 'Screening office', role: 'owner', slug: 'screening-office' };
const prices = {
  subtotal_cents: 2000,
  discount_cents: 500,
  fees_cents: 200,
  tax_cents: 221,
  total_cents: 1921,
};
const heading = (page, name) =>
  page.getByRole('heading', { name, exact: true }).first().waitFor({ timeout: 8000 });
const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click();
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: resolve('previews', 'fixture-' + name + '.png') });
}
try {
  for (const [look, width] of [
    ['poster', 1440],
    ['calendar', 375],
  ]) {
    const p = await browser.newPage({
      viewport: { width, height: width === 375 ? 812 : 960 },
      reducedMotion: 'reduce',
    });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const order = {
      id: 'counter',
      can_manage: true,
      event_id: event.id,
      status: 'pending',
      expires_at: '2030-12-13T02:00:00Z',
      items: [{ ticket_type_id: type.id, quantity: 1, seats: ['A2'] }],
      ...prices,
    };
    const ticket = {
      id: 'entry',
      order_id: 'counter',
      event_id: event.id,
      ticket_type_id: type.id,
      seat: 'A2',
      status: 'valid',
      price_cents: 2000,
      price_paid_cents: 1500,
      fee_cents: 200,
      tax_cents: 221,
      transfer_count: 0,
      holder_email: owner.email,
    };
    let requested,
      createdPromo,
      transferPosts = 0;
    const go = (hash) => p.goto(origin + '?look=' + look + '#' + hash);
    await p.route('**/local/**', async (route) => {
      const url = new URL(route.request().url()),
        path = url.pathname,
        method = route.request().method();
      const reply = (value, status = 200) => route.fulfill({ status, json: value });
      if (path === '/local/session') return reply({ guest: 'fixture-wallet', kind: 'named' });
      if (path === '/local/account') return reply({ user: owner });
      if (path === '/local/events') return reply({ events: [event] });
      if (path === '/local/events/cinema') return reply({ event, tickets: [type] });
      if (path === '/local/events/cinema/orders') {
        requested = route.request().postDataJSON();
        return reply({ order }, 201);
      }
      if (path === '/local/orders/counter/pay') {
        order.status = 'paid';
        return reply({ order, tickets: [ticket] });
      }
      if (path === '/local/orders/counter')
        return reply({ order, tickets: order.status === 'paid' && !transferPosts ? [ticket] : [] });
      if (path === '/local/wallet')
        return reply({ orders: [order], tickets: transferPosts ? [] : [ticket] });
      if (path === '/local/api/events/cinema/ticket-types/balcony/seats')
        return reply({
          items: [
            { label: 'A1', status: 'held' },
            { label: 'A2', status: 'available' },
            { label: 'A3', status: 'sold' },
            { label: 'A4', status: 'available' },
          ],
        });
      if (path === '/local/api/events/cinema') return reply({ event, ticket_types: [type] });
      if (path === '/local/api/events') return reply({ items: [event] });
      if (path === '/local/api/tickets/entry')
        return transferPosts ? reply({ error: { code: 'not_found' } }, 404) : reply({ ticket });
      if (path === '/local/api/tickets/entry/transfer') {
        assert.equal(route.request().postDataJSON().to_email, 'friend@fixture.invalid');
        transferPosts++;
        Object.assign(ticket, { holder_email: 'friend@fixture.invalid', transfer_count: 1 });
        return reply({ ticket });
      }
      if (path === '/local/api/orgs') return reply({ items: [org] });
      if (path === '/local/api/orgs/office') return reply({ org });
      if (path === '/local/api/orgs/office/teams') return reply({ items: [] });
      if (path === '/local/api/orgs/office/members')
        return reply({ items: [{ user: owner, role: 'owner' }] });
      if (path === '/local/api/orgs/office/events') return reply({ items: [event] });
      if (path === '/local/api/orgs/office/events/cinema')
        return reply({ event, ticket_types: [type] });
      if (path === '/local/api/orgs/office/events/cinema/promo-codes') {
        if (method === 'POST') {
          createdPromo = {
            id: 'promo',
            created_at: new Date().toISOString(),
            redemptions: 0,
            ...route.request().postDataJSON(),
          };
          return reply({ promo_code: createdPromo }, 201);
        }
        return reply({ items: createdPromo ? [createdPromo] : [] });
      }
      if (path === '/local/api/orgs/office/ledger')
        return reply({
          items: [],
          summary: {
            gross_cents: 1921,
            refunded_cents: 0,
            net_cents: 1921,
            fees_cents: 200,
            tax_cents: 221,
          },
        });
      throw Error('Unexpected fixture read ' + method + ' ' + path);
    });
    await go('/host/office/events/cinema');
    await heading(p, event.title);
    await p.getByRole('link', { name: 'Promo codes' }).click();
    await heading(p, 'Promo codes');
    await p.getByText('Create promo code', { exact: true }).first().click();
    const f = p.locator('form[data-work-form=promo-create]');
    await f.locator('[name=code]').fill('cinema25');
    await f.locator('[name=discount_value]').fill('25');
    await f.locator('button[type=submit]').click();
    await p.getByText('CINEMA25', { exact: false }).first().waitFor();
    assert.equal(createdPromo.code, 'CINEMA25');
    await capture(p, 'promo-' + look);
    await go('/event/cinema');
    await heading(p, event.title);
    await p.getByLabel('Promo code (optional)').fill('cinema25');
    await p.getByRole('link', { name: 'Choose seats' }).click();
    await heading(p, 'Choose seats');
    assert.ok(await p.getByLabel('A1 (On hold)', { exact: true }).isDisabled());
    await p.getByLabel('A2', { exact: true }).check();
    await capture(p, 'seats-' + look);
    await click(p, 'Use selected seats');
    await heading(p, event.title);
    assert.match(await p.locator('[data-total]').textContent(), /24.86/);
    assert.equal(await p.getByLabel('Promo code (optional)').inputValue(), 'cinema25');
    await click(p, 'Reserve tickets');
    await heading(p, 'Confirm your booking');
    assert.deepEqual(requested.items, [{ ticket_type_id: 'balcony', seats: ['A2'] }]);
    assert.equal(requested.promo_code, 'CINEMA25');
    assert.match(await p.getByLabel('Price breakdown').innerText(), /19.21/);
    await p.getByText('Seat A2', { exact: true }).waitFor();
    await capture(p, 'price-' + look);
    await click(p, 'Confirm test payment');
    await heading(p, 'Your tickets are ready');
    await p.getByText('Seat A2', { exact: true }).waitFor();
    await p.getByRole('link', { name: 'View my tickets' }).click();
    await heading(p, 'My tickets');
    await p.getByRole('link', { name: /Ticket seat A2 details/ }).click();
    await p.getByLabel('Recipient email').fill('friend@fixture.invalid');
    await click(p, 'Review transfer');
    const confirm = p.locator('form[data-work-form=transfer-confirm]');
    await confirm.waitFor();
    assert.equal(transferPosts, 0);
    await capture(p, 'transfer-' + look);
    if (await confirm.locator('input[type=checkbox]').count())
      await confirm.locator('input[type=checkbox]').check();
    await confirm.getByRole('button').click();
    await heading(p, 'My orders');
    assert.equal(transferPosts, 1);
    await go('/host/office/ledger');
    await heading(p, 'Ledger');
    assert.match(await p.getByLabel('Fees and tax retained').innerText(), /2.21/);
    await capture(p, 'fee-ledger-' + look);
    await checkSalesRegressions(p, { go, heading, click, event, type, order });
    await p.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Disabled', 'SecurityError'); } });
    });
    await go('/seats/cinema/balcony');
    await p.reload();
    await heading(p, 'Choose seats');
    await p.getByLabel('A2', { exact: true }).check();
    await click(p, 'Use selected seats');
    await p.getByText('Allow browser storage to keep your seat selection.', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await p.close();
    console.log(
      'PASS ' +
        look +
        ' browser fixture: host promo, held/sold and selected seats, draft promo persistence, exact seat order, recorded fee/tax discount, explicit transfer review and ledger.',
    );
  }
} finally {
  await browser.close();
}
