import test from 'node:test';
import assert from 'node:assert/strict';
import { transferAction, transferLink, transferPage } from '../public/transfers.js';

const id = 'ticket-17';
const first = 'box17@example.test';
const next = 'aisle4@example.test';
const oldCode = 'synthetic-original-pass';
const newCode = 'synthetic-replacement-pass';
const endpoint = 'tickets/' + id;
const fail = (status, code) => Object.assign(new Error(code), { status, code });

// The fixture models the holder endpoints in memory. Each browser has its own API
// function. Each fresh render receives only the review from the preceding form.
function fixture(t) {
  t.mock.method(globalThis, 'FormData', function (form) { return Object.entries(form); });
  const ticket = {
    id, event_id: 'event-8', ticket_type_id: 'balcony', order_id: 'order-2',
    holder_email: first, transfer_count: 0, status: 'valid', seat: 'B-17', code: oldCode,
  };
  const event = { title: 'Sunday matinee', status: 'published', starts_at: '2099-03-28T18:00:00Z' };
  const writes = [];
  let outcome, confirmation;
  function browser(email) {
    const api = async (path, options) => {
      if (path === 'events/event-8' && event.status === 'draft') throw fail(404, 'not_found');
      if (path === 'events/event-8')
        return { event: { ...event }, ticket_types: [{ id: 'balcony', name: 'Balcony' }] };
      assert.ok(path === endpoint || path === endpoint + '/transfer');
      if (path.endsWith('/transfer')) writes.push(structuredClone(options));
      if (!email) throw fail(401, 'unauthenticated');
      if (email.toLowerCase() !== ticket.holder_email.toLowerCase()) throw fail(404, 'not_found');
      if (path === endpoint) return { ticket: { ...ticket } };
      if (outcome) throw outcome;
      assert.equal(options.method, 'POST');
      ticket.holder_email = options.body.to_email;
      ticket.transfer_count++;
      ticket.code = newCode;
      return confirmation ?? { ticket: { ...ticket } };
    };
    let ctx;
    return {
      page() { const review = ctx?.nextReview; ctx = { api }; return transferPage(ctx, id, review); },
      action(name, fields = {}) { return transferAction(ctx, 'transfer-' + name, fields); },
      async review(to_email = next) {
        await this.page();
        await this.action('review', { to_email });
        return this.page();
      },
    };
  }
  return { ticket, event, writes, browser, denyWrite(error) { outcome = error; },
    confirmWith(response) { confirmation = response; } };
}

test('holder reviews the recipient and seat before a code-free transfer confirmation', async (t) => {
  const { ticket, browser, writes } = fixture(t);
  const holder = browser(first.toUpperCase());
  const review = await holder.review(' ' + next + ' ');
  for (const value of [first, next, 'B-17', 'Sunday matinee', 'Balcony', 'transfer-confirm'])
    assert.ok(review.includes(value), value);
  assert.equal(writes.length, 0);
  assert.ok(!review.includes(oldCode));
  const result = await holder.action('confirm');
  assert.deepEqual(writes, [{ method: 'POST', body: { to_email: next } }]);
  assert.ok(result.message.includes(next));
  assert.ok(!JSON.stringify(result).includes(newCode));
  assert.equal(ticket.seat, 'B-17');
  const previous = await holder.page();
  assert.doesNotMatch(previous, /transfer-review|B-17|@example|synthetic-.*pass/);
  const recipient = await browser(next).page();
  assert.ok(recipient.includes(next));
  assert.match(recipient, /transfer-review/);
  assert.doesNotMatch(recipient, /synthetic-.*pass/);
});

test('a ticket link carries only the ticket ID', () => {
  assert.match(transferLink({ id, code: oldCode }), /href="#\/ticket\/ticket-17"/);
  assert.ok(!transferLink({ id, code: oldCode }).includes(oldCode));
  assert.equal(transferLink({}), '');
});

test('only the holder can open details, including after a buyer passes the ticket on', async (t) => {
  const { ticket, writes, browser } = fixture(t);
  ticket.holder_email = next;
  ticket.transfer_count = 1;
  for (const email of [first, 'staff@example.test', 'owner@example.test', 'guest@example.test', null]) {
    const denied = browser(email);
    const html = await denied.page();
    assert.match(html, email ? /unavailable to this account/ : /Sign in/);
    assert.doesNotMatch(html, /data-work-form|@example|B-17|synthetic-.*pass/);
    await denied.action('confirm');
  }
  assert.equal(writes.length, 0);
  assert.match(await browser(next.toUpperCase()).page(), /transfer-review/);
});

test('validation and changing the recipient leave the ticket with its holder', async (t) => {
  const { browser, writes } = fixture(t);
  const holder = browser(first);
  await holder.page();
  for (const to_email of ['', 'aisle4', 'two words@example.test', ' ' + first.toUpperCase() + ' ']) {
    await assert.rejects(holder.action('review', { to_email }), e => /valid email/.test(e.publicMessage));
  }
  await holder.action('confirm');
  await holder.review();
  await holder.action('edit');
  const html = await holder.page();
  assert.match(html, /transfer-review/);
  assert.ok(html.includes('value="' + next + '"'));
  assert.doesNotMatch(html, /transfer-confirm/);
  await holder.action('confirm');
  assert.equal(writes.length, 0);
});

for (const [description, change, expected] of [
  ['void ticket', f => { f.ticket.status = 'void'; }, /ticket is void/i],
  ['checked-in ticket', f => { f.ticket.status = 'checked_in'; }, /already been checked in/],
  ['fourth transfer', f => { f.ticket.transfer_count = 3; }, /three times/],
  ['started event', f => { f.event.starts_at = '2001-01-01T00:00:00Z'; }, /Transfers are closed/],
  ['cancelled event', f => { f.event.status = 'cancelled'; }, /Transfers are closed/],
  ['unpublished event', f => { f.event.status = 'draft'; }, /Transfers are closed/],
]) {
  test(description + ' closes a pending review', async (t) => {
    const f = fixture(t);
    const holder = f.browser(first);
    await holder.page();
    await holder.action('review', { to_email: next });
    change(f);
    const html = await holder.page();
    assert.match(html, expected);
    assert.doesNotMatch(html, /transfer-confirm|transfer-review|synthetic-.*pass/);
    await holder.action('confirm');
    assert.equal(f.writes.length, 0);
  });
}

test('a ticket transferred away and back requires a fresh review', async (t) => {
  const { ticket, browser, writes } = fixture(t);
  const holder = browser(first);
  await holder.review();
  ticket.transfer_count = 2;
  const result = await holder.action('confirm');
  assert.match(result.message, /ticket changed/i);
  assert.doesNotMatch(result.message, /transferred to/i);
  assert.equal(writes.length, 0);
  assert.match(await holder.page(), /last transfer available/);
});

test('an incomplete acknowledgement after a transfer prompts verification without repeating the write', async (t) => {
  const { browser, confirmWith, writes } = fixture(t);
  const holder = browser(first);
  await holder.review();
  confirmWith({});
  const result = await holder.action('confirm');
  assert.match(result.message, /could not be confirmed/);
  await holder.action('confirm');
  assert.equal(writes.length, 1);
});

for (const [status, code, expected] of [
  [400, 'validation_error', /recipient/],
  [401, 'unauthenticated', /Sign in/],
  [404, 'not_found', /unavailable to this account/],
  [409, 'ticket_checked_in', /checked in/],
  [409, 'ticket_void', /void/],
  [409, 'transfer_limit_reached', /three times/],
  [409, 'transfer_closed', /closed/],
  [503, 'unavailable', /could not be confirmed/],
]) {
  test('a ' + code + ' response at confirmation clears the reviewed action', async (t) => {
    const { browser, denyWrite, writes } = fixture(t);
    const holder = browser(first);
    await holder.review();
    denyWrite(fail(status, code));
    const result = await holder.action('confirm');
    assert.match(result.message, expected);
    assert.doesNotMatch(result.message, /synthetic-.*pass/);
    await holder.action('confirm');
    assert.equal(writes.length, 1);
  });
}

test('a double submit from one review sends one request', async (t) => {
  const { browser, writes } = fixture(t);
  const holder = browser(first);
  await holder.review();
  const results = await Promise.all([holder.action('confirm'), holder.action('confirm')]);
  assert.equal(writes.length, 1);
  assert.equal(results.filter(r => /Ticket transferred to/.test(r.message)).length, 1);
});

test('two simultaneous holder confirmations report the one fixture winner and the stale tab', async (t) => {
  const { ticket, browser, writes } = fixture(t);
  const a = browser(first), b = browser(first);
  await Promise.all([a.review(next), b.review('standing@example.test')]);
  const results = await Promise.all([a.action('confirm'), b.action('confirm')]);
  assert.equal(writes.length, 2);
  assert.equal(ticket.transfer_count, 1);
  assert.equal(results.filter(r => r.message === 'Ticket transferred to ' + ticket.holder_email + '.').length, 1);
  assert.equal(results.filter(r => /unavailable to this account/.test(r.message)).length, 1);
  assert.doesNotMatch(JSON.stringify(results), /synthetic-.*pass/);
});
