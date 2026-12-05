import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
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
const origin = 'http://127.0.0.1:18480/';
const make = (width) =>
  browser.newPage({
    viewport: { width, height: width === 375 ? 812 : 960 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
const owner = await make(1440),
  buyer = await make(375),
  recipient = await make(375),
  staff = await make(1440);
const errors = [];
for (const page of [owner, buyer, recipient, staff]) {
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => errors.push(e.message));
}
const go = (p, route, look = p === owner ? 'calendar' : 'poster') =>
  p.goto(origin + '?look=' + look + '#' + route);
const heading = (p, n) =>
  p.getByRole('heading', { name: n, exact: true }).first().waitFor();
const click = (p, n) =>
  p.getByRole('button', { name: n, exact: true }).first().click();
const open = (p, n) =>
  p.locator('summary').filter({ hasText: n }).first().click();
const form = (p, n) =>
  p.locator('form[data-work-form="' + n + '"]:visible').first();
const submit = (f) => f.locator('button[type=submit]').click();
const fill = (f, name, value) =>
  f.locator('[name=' + name + ']').fill(String(value));
const status = (p, text) =>
  p.locator('#workspace-message').filter({ hasText: text }).waitFor();
const current = (p) => new URL(p.url()).hash.slice(1);
async function snap(p, id) {
  await p.waitForFunction(() => document.title.startsWith(document.querySelector('main h1')?.textContent || ''));
  await p.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo({top:0, behavior:'instant'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await p.screenshot({ path: resolve('previews', 'live-' + id + '.png') });
}
async function signup(p, name) {
  const email = 'desk-' + randomUUID().slice(0, 10) + '@gatehouse.invalid';
  await go(p, '/signup');
  await heading(p, 'Create an account');
  const f = form(p, 'account-signup');
  await fill(f, 'name', name);
  await fill(f, 'email', email);
  await fill(f, 'password', randomUUID() + 'n');
  await submit(f);
  await heading(p, 'Your account');
  return email;
}
async function team(base, title) {
  await go(owner, base + '/teams');
  await open(owner, 'Create a root team');
  const f = form(owner, 'team-create');
  await fill(f, 'name', title);
  await submit(f);
  await heading(owner, title);
  return current(owner);
}
let createdEvent;
try {
  await go(owner, '/');
  await heading(owner, 'Discover events');
  const available = await owner.evaluate(async () => {
    const { localFetch } = await import('/browser-request.js');
    const result = await (await localFetch('/local/events')).json();
    const e = result.events[0];
    return e && Number.isInteger(e.tax_rate_bps);
  });
  assert.ok(
    available,
    'Addendum B is not yet active on the dedicated preview; no fixtures were created.',
  );
  await go(owner, '/host');
  await click(owner, 'Try as owner');
  await heading(owner, 'Gatehouse Studio');
  const base = current(owner);
  const covered = await team(base, 'Cinema door'),
    other = await team(base, 'Afternoon screenings');
  const staffEmail = await signup(staff, 'Theatre usher');
  await go(owner, base + '/members');
  await open(owner, 'Add a member');
  let member = form(owner, 'host-member-add');
  await fill(member, 'email', staffEmail);
  await member.locator('[name=role]').selectOption('staff');
  await submit(member);
  await status(owner, 'Member added');
  await go(owner, covered);
  await open(owner, 'Add a member or lead');
  member = form(owner, 'team-add-member');
  const staffChoice = await member
    .locator('[name=user_id] option')
    .evaluateAll(
      (options) =>
        options.find((o) => o.textContent.includes('Theatre usher'))?.value,
    );
  assert.ok(staffChoice);
  await member.locator('[name=user_id]').selectOption(staffChoice);
  await member.locator('[name=role]').selectOption('member');
  await member.locator('[name=confirmed]').check();
  await submit(member);
  await status(owner, 'Team member added');
  await go(owner, base + '/events/new');
  await heading(owner, 'Create an event');
  let f = form(owner, 'event-create');
  await fill(f, 'title', 'Night screening');
  await fill(
    f,
    'description',
    'A short film followed by a discussion. Balcony seats are numbered.',
  );
  const date = new Date(Date.now() + 97 * 86400000).toISOString().slice(0, 10);
  await fill(f, 'starts_at_local', date + 'T19:00');
  await fill(f, 'ends_at_local', date + 'T21:00');
  await fill(f, 'tax_rate', '13');
  await f.locator('[name=team_id]').selectOption(covered.split('/').at(-1));
  await submit(f);
  await heading(owner, 'Night screening');
  const eventPath = (createdEvent = current(owner)),
    id = eventPath.split('/').at(-1);
  f = form(owner, 'event-ticket-create');
  await fill(f, 'name', 'Balcony');
  await fill(f, 'price', '20');
  await fill(f, 'fee', '2');
  await fill(f, 'max_per_order', '2');
  await fill(f, 'seats', 'A1, A2, A3, A4');
  await submit(f);
  await status(owner, 'Ticket type added');
  await click(owner, 'Publish event');
  await status(owner, 'Event published');
  await owner.getByRole('link', { name: 'Promo codes' }).click();
  await heading(owner, 'Promo codes');
  await open(owner, 'Create promo code');
  f = form(owner, 'promo-create');
  await fill(f, 'code', 'CINEMA25');
  await fill(f, 'discount_value', '25');
  await fill(f, 'max_redemptions', '6');
  await submit(f);
  await owner.getByText('CINEMA25', { exact: false }).first().waitFor();
  await snap(owner, 'promo-desktop');
  await go(staff, eventPath + '/promos', 'calendar');
  await heading(staff, 'Promo codes');
  await open(staff, 'Edit CINEMA25');
  let edit = form(staff, 'promo-edit');
  await fill(edit, 'max_redemptions', '7');
  await submit(edit);
  await status(staff, 'Promo code updated');
  await staff.getByText(/0 of 7 redeemed/).waitFor();
  await snap(staff, 'scoped-promo-desktop');
  await signup(buyer, 'Screening guest');
  const recipientEmail = await signup(recipient, 'Balcony guest');
  await go(buyer, '/event/' + id);
  await heading(buyer, 'Night screening');
  await buyer.getByLabel('Promo code (optional)').fill('cinema25');
  await buyer.getByRole('link', { name: 'Choose seats' }).click();
  await heading(buyer, 'Choose seats');
  await buyer.getByLabel('A2', { exact: true }).check();
  await snap(buyer, 'seats-poster-mobile');
  await click(buyer, 'Use selected seats');
  await heading(buyer, 'Night screening');
  assert.match(await buyer.locator('[data-total]').textContent(), /24.86/);
  await click(buyer, 'Reserve tickets');
  await heading(buyer, 'Confirm your booking');
  const orderPath = current(buyer);
  assert.match(await buyer.getByLabel('Price breakdown').innerText(), /19.21/);
  await snap(buyer, 'price-poster-mobile');
  await go(recipient, '/event/' + id, 'calendar');
  await recipient.getByRole('link', { name: 'Choose seats' }).click();
  await heading(recipient, 'Choose seats');
  assert.ok(
    await recipient.getByLabel('A2 (On hold)', { exact: true }).isDisabled(),
  );
  await snap(recipient, 'held-seat-calendar-mobile');
  await click(buyer, 'Confirm test payment');
  await heading(buyer, 'Your tickets are ready');
  await buyer.getByRole('link', { name: 'View my tickets' }).click();
  await heading(buyer, 'My tickets');
  await click(buyer, 'Show entry codes');
  const oldCode = await buyer
    .locator('.admission-code code')
    .first()
    .textContent();
  await click(buyer, 'Hide entry codes');
  await buyer.getByRole('link', { name: 'Ticket seat A2 details' }).click();
  const ticketPath = current(buyer);
  await buyer.getByLabel('Recipient email').fill(recipientEmail);
  await click(buyer, 'Review transfer');
  f = form(buyer, 'transfer-confirm');
  await f.waitFor();
  await snap(buyer, 'transfer-poster-mobile');
  await submit(f);
  await heading(buyer, 'My orders');
  await go(buyer, ticketPath);
  await heading(buyer, 'Ticket unavailable');
  await go(buyer, orderPath);
  await buyer
    .getByText('Transferred to ' + recipientEmail, { exact: false })
    .waitFor();
  assert.equal(
    await buyer.getByRole('button', { name: 'Show entry codes' }).count(),
    0,
  );
  await go(recipient, '/tickets', 'calendar');
  await heading(recipient, 'My tickets');
  await click(recipient, 'Show entry codes');
  assert.notEqual(
    await recipient.locator('.admission-code code').first().textContent(),
    oldCode,
  );
  await click(recipient, 'Hide entry codes');
  await go(owner, eventPath + '/door');
  await owner
    .getByText(/Balcony.*Seat A2/)
    .first()
    .waitFor();
  await snap(owner, 'door-seat-desktop');
  await go(owner, base + '/orders');
  await heading(owner, 'Orders');
  await owner
    .getByRole('link', { name: /Night screening/ })
    .first()
    .click();
  f = form(owner, 'host-refund');
  await f.locator('[name=ticket_ids]').check();
  await f.locator('[name=confirm]').check();
  await submit(f);
  await status(owner, 'Refund recorded');
  await owner.getByText('$17.21', { exact: true }).first().waitFor();
  await go(owner, base + '/ledger');
  await heading(owner, 'Ledger');
  await owner.getByLabel('Fees and tax retained').waitFor();
  await snap(owner, 'fee-ledger-desktop');
  await go(recipient, '/tickets', 'calendar');
  await heading(recipient, 'My tickets');
  await click(recipient, 'Refresh tickets');
  await recipient.getByText('Void', { exact: true }).waitFor();
  await snap(recipient, 'void-calendar-mobile');
  assert.equal(
    await recipient.getByRole('button', { name: 'Show entry codes' }).count(),
    0,
  );
  await go(buyer, '/event/' + id, 'calendar');
  await heading(buyer, 'Night screening');
  await buyer.getByRole('link', { name: 'Choose seats' }).click();
  await buyer.getByLabel('A3', { exact: true }).check();
  await click(buyer, 'Use selected seats');
  await heading(buyer, 'Night screening');
  await click(buyer, 'Reserve tickets');
  await heading(buyer, 'Confirm your booking');
  await click(buyer, 'Confirm test payment');
  await heading(buyer, 'Your tickets are ready');
  await click(buyer, 'Show entry codes');
  const doorCode = await buyer
    .locator('.admission-code code')
    .first()
    .textContent();
  await click(buyer, 'Hide entry codes');
  await go(staff, eventPath + '/door', 'calendar');
  await heading(staff, 'Attendees & check-in');
  await fill(form(staff, 'event-check-in'), 'code', doorCode);
  await click(staff, 'Check in');
  await status(staff, 'Seat A3');
  await snap(staff, 'checked-seat-desktop');
  await go(owner, eventPath);
  await heading(owner, 'Night screening');
  f = form(owner, 'event-update');
  await f.locator('[name=team_id]').selectOption(other.split('/').at(-1));
  await submit(f);
  await status(owner, 'Event details saved');
  await go(staff, eventPath + '/promos', 'calendar');
  await heading(staff, 'Couldn’t open this page');
  assert.equal(await form(staff, 'promo-create').count(), 0);
  await go(staff, eventPath + '/door', 'calendar');
  await heading(staff, 'Couldn’t open this page');
  assert.equal(await form(staff, 'event-check-in').count(), 0);
  await go(owner, eventPath);
  await heading(owner, 'Night screening');
  await open(owner, 'Cancel event');
  f = form(owner, 'event-cancel');
  await f.locator('[name=confirm]').check();
  await submit(f);
  await status(owner, 'Event cancelled');
  createdEvent = null;
  assert.deepEqual(errors, []);
  console.log(
    'PASS live Addendum B: synthetic owner, two named holders, 13% event tax, seated tier with $2 fee, 25% promo, public held seat, exact $19.21 order, holder transfer and replacement code, $17.21 refund, retained fee ledger and voided admission, team-scoped promo editing and seat check-in, access removed after team reassignment.',
  );
} finally {
  if (createdEvent) {
    try {
      await go(owner, createdEvent);
      await open(owner, 'Cancel event');
      const f = form(owner, 'event-cancel');
      await f.locator('[name=confirm]').check();
      await submit(f);
      await status(owner, 'Event cancelled');
    } catch {
      console.log('Could not confirm cleanup of the test event.');
    }
  }
  await browser.close();
}
