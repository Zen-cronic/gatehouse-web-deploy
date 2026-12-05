import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { eventDate } from '../public/booking.js';
import { hostPage } from '../public/host.js';
import { when } from '../public/workspace-ui.js';
import { surface } from './fixtures/browser-surface.mjs';

test('discovery, checkout and organization dates fall back to an identified UTC time', () => {
  const instant = '2030-12-11T18:00:00Z';
  assert.match(eventDate(instant, 'unknown', { hour: 'numeric', minute: '2-digit' }), /6:00.*UTC/i);
  assert.match(when(instant, 'unknown'), /UTC/);
  assert.doesNotMatch(when(instant, 'America/Toronto'), /UTC/);
});

test('the ledger distinguishes verified zero balances from missing or malformed totals', async () => {
  const summary = { gross_cents: 0, refunded_cents: 0, net_cents: 0 };
  const page = data => hostPage({ role: 'owner', org: { id: 'studio' }, api: async () => ({ items: [], summary: data }) }, ['ledger']);
  assert.match(await page(summary), /\$0\.00/);
  for (const value of [undefined, null, '0']) await assert.rejects(page({ ...summary, net_cents: value }), { code: 'unavailable' });
});

const item = { ticket_type_id: 'floor', quantity: 1 };
const event = { id: 'fair', title: 'Fair', timezone: 'America/Toronto', starts_at: '2099-01-01T18:00:00Z', status: 'published' };
const tier = { id: 'floor', name: 'Floor', remaining: 4, max_per_order: 2, price_cents: 100 };
const named = { kind: 'named', guest: 'alex-tag' };

test('the reservation UI restores the original key after sign-in and reopens quantities on a definitive 413', async t => {
  const bodies = [];
  let actor = named;
  const ui = surface(t, '/event/fair', async (path, opts) => {
    if (path === '/local/session') return { data: actor };
    if (path === '/local/events/fair') return { data: { event, tickets: [tier] } };
    assert.equal(path, '/local/events/fair/orders');
    bodies.push(JSON.parse(opts.body));
    return bodies.length === 1 ? { status: 503, data: { error: 'unavailable' } } :
      { status: 413, data: { error: 'payload_too_large' } };
  });
  ui.local.setItem('gatehouse.account', 'signed-in');
  await import('../public/app.js?fixture=reservation');
  await nextTurn();
  await ui.click('reserve');
  assert.match(ui.main.html, /Check my reservation/);
  actor = { kind: 'named', guest: 'sam-tag' };
  ui.local.setItem('gatehouse.account-change', actor.guest);
  ui.events['gatehouse-account']();
  await nextTurn();
  assert.doesNotMatch(ui.main.html, /Check my reservation/);
  actor = named;
  ui.local.setItem('gatehouse.account-change', actor.guest);
  ui.events['gatehouse-account']();
  await nextTurn();
  assert.match(ui.main.html, /Check my reservation/);
  await ui.click('reserve');
  assert.deepEqual(bodies[1], bodies[0]);
  assert.match(ui.notice.textContent, /fewer ticket types/);
  assert.doesNotMatch(ui.main.html, /Check my reservation/);
  assert.match(ui.main.html, /data-action="reserve" >Reserve tickets/);
});

test('a missed login acknowledgement and slow metadata preserve the account and selected decline', async t => {
  const metadata = Promise.withResolvers(), verify = Promise.withResolvers();
  let sessions = 0, sent;
  const order = { id: 'held', event_id: 'fair', can_manage: true, total_cents: 100, items: [item],
    status: 'pending', expires_at: '2099-01-01T17:00:00Z' };
  const ui = surface(t, '/order/held', async (path, opts) => {
    if (path === '/local/session') {
      if (++sessions === 2) await verify.promise;
      return { data: named };
    }
    if (path === '/local/orders/held') return { data: { order } };
    if (path === '/local/events/fair') { await metadata.promise; return { data: { event, tickets: [tier] } }; }
    assert.equal(path, '/local/api/orders/held/pay');
    sent = { body: JSON.parse(opts.body), actor: opts.headers.get('x-gatehouse-expect-actor') };
    return { status: 402, data: { error: { code: 'payment_declined' } } };
  });
  await import('../public/app.js?fixture=payment');
  await nextTurn();
  assert.equal(ui.local.getItem('gatehouse.account'), 'signed-in');
  ui.main.outcome.value = 'decline';
  const submit = ui.click('pay');
  metadata.resolve();
  await nextTurn();
  assert.equal(ui.main.outcome.value, 'decline');
  verify.resolve();
  await submit;
  assert.deepEqual(sent, { body: { card_number: '4000000000000002' }, actor: named.guest });
});

test('a saved waitlist marker shows order recovery and permits rejoining a sold-out tier as the rendered actor', async t => {
  const path = '/queue/fair/floor';
  const writes = [];
  const ui = surface(t, path, async (url, opts) => {
    if (url === '/local/api/events/fair') return { data: { event, ticket_types: [{ ...tier, remaining: 0 }] } };
    assert.equal(opts.headers.get('x-gatehouse-expect-actor'), named.guest);
    if (url.endsWith('/waitlist/me')) return { status: 404, data: { error: { code: 'not_found' } } };
    writes.push([url, opts.method]); return { data: {} };
  });
  ui.local.setItem('gatehouse.wait.alex-tag.fair.floor', '123');
  const { workspacePage } = await import('../public/workspace.js?fixture=queue');
  const html = await workspacePage(path, async () => named);
  assert.match(html, /View my orders/);
  assert.match(html, /Join waitlist/);
  t.mock.method(globalThis, 'FormData', function () { return []; });
  const form = { dataset: { workForm: 'queue-join' }, querySelectorAll: () => [] };
  await ui.docEvents.submit({ preventDefault() {}, target: { closest: () => form } });
  assert.deepEqual(writes, [['/local/api/events/fair/ticket-types/floor/waitlist', 'POST']]);
});

test('a denied CSV export invalidates the rendered roster and reloads the host workspace', async t => {
  const path = '/host/studio/events/fair/door';
  let revoked = false, exports = 0;
  const ui = surface(t, path, async (url, opts) => {
    if (url === '/local/account') return { data: { user: { id: 'alex', name: 'Alex' } } };
    assert.equal(opts.headers.get('x-gatehouse-expect-user'), 'alex');
    if (url === '/local/api/orgs') return { data: { items: revoked ? [] : [{ id: 'studio', role: 'owner' }] } };
    if (url === '/local/api/orgs/studio') return { data: { org: { id: 'studio', name: 'Studio' } } };
    if (url.endsWith('/events/fair')) return { data: { event, ticket_types: [tier] } };
    if (url.endsWith('/attendees')) return { data: { items: [{ holder_name: 'Fixture attendee', status: 'valid' }] } };
    assert.ok(url.endsWith('/attendees.csv'));
    exports++;
    return { status: 403, data: { error: { code: 'forbidden' } } };
  });
  const { workspacePage } = await import('../public/workspace.js?fixture=export');
  const html = await workspacePage(path, async () => named);
  assert.equal(ui.local.getItem('gatehouse.account'), 'signed-in');
  assert.match(html, /Fixture attendee/);
  t.mock.method(globalThis, 'FormData', function () { return [['event_id','fair']]; });
  const form = { dataset: { workForm: 'event-export' }, querySelectorAll: () => [] };
  let reload;
  ui.events['gatehouse-render'] = () => { reload = workspacePage(path, async () => named).catch(error => error); };
  revoked = true;
  await ui.docEvents.submit({ preventDefault() {}, target: { closest: () => form } });
  assert.equal(exports, 1);
  assert.equal((await reload).code, 'not_found');
});

test('a host viewing another buyer’s pending receipt has read-only details', async t => {
  const ui = surface(t, '/order/held', async path => {
    if (path === '/local/session') return { data: named };
    if (path === '/local/events/fair') return { data: { event } };
    assert.equal(path, '/local/orders/held');
    return { data: { order: { id: 'held', event_id: 'fair', items: [item], status: 'pending',
      can_manage: false, total_cents: 100, expires_at: '2099-01-01T17:00:00Z' } } };
  });
  await import('../public/app.js?fixture=receipt');
  await nextTurn();
  assert.match(ui.main.html, /Reservation details/);
  assert.doesNotMatch(ui.main.html, /data-action="(?:pay|cancel)"/);
});

test('a seated promo and a quantity line retry as one account-bound basket after sign-in', async t => {
  const entered = { ...event, tax_rate_bps: 1300 };
  const balcony = { ...tier, id: 'balcony', seated: true, fee_cents: 25 };
  const items = [item, { ticket_type_id: balcony.id, seats: ['B2', 'B1'] }];
  const attempt = { key: 'mixed-attempt', items, promo_code: 'EARLY20', guest: named.guest };
  let actor = { kind: 'named', guest: 'sam-tag' };
  let submitted;
  const ui = surface(t, '/event/fair', async (path, opts) => {
    if (path === '/local/session') return { data: actor };
    if (path === '/local/events/fair') return { data: { event: entered, tickets: [tier, balcony] } };
    assert.equal(path, '/local/events/fair/orders');
    submitted = { actor: opts.headers.get('x-gatehouse-expect-actor'), body: JSON.parse(opts.body) };
    return { data: { order: { id: 'held' } } };
  });
  ui.tab.setItem('gatehouse.reservation.fair', JSON.stringify(attempt));
  ui.local.setItem('gatehouse.account', 'signed-in');
  await import('../public/app.js?fixture=mixed-retry');
  await nextTurn();
  assert.doesNotMatch(ui.main.html, /Check my reservation|EARLY20|B2, B1/);
  actor = named;
  ui.local.setItem('gatehouse.account-change', 'signed-back-in');
  ui.events['gatehouse-account']();
  await nextTurn();
  for (const expected of ['Check my reservation', 'EARLY20', 'B2, B1']) assert.ok(ui.main.html.includes(expected));
  await ui.click('reserve');
  assert.deepEqual(submitted, { actor: named.guest, body: attempt });
  assert.equal(ui.tab.length, 0);
  assert.equal(ui.address.hash, '#/order/held');
});

test('transfer review survives a workspace render and binds the confirmation to the rendered holder', async t => {
  const path = '/ticket/entry';
  const ticket = { id: 'entry', event_id: 'fair', ticket_type_id: 'floor', status: 'valid',
    holder_email: 'alex@fixture.invalid', transfer_count: 0, seat: 'B2' };
  const recipient = 'next@fixture.invalid';
  const writes = [];
  let actor = named;
  const ui = surface(t, path, async (url, opts) => {
    assert.equal(opts.headers.get('x-gatehouse-expect-actor'), actor.guest);
    if (url.endsWith('/events/fair')) return { data: { event, ticket_types: [tier] } };
    if (url.endsWith('/tickets/entry')) return { data: { ticket } };
    assert.ok(url.endsWith('/tickets/entry/transfer'));
    writes.push(JSON.parse(opts.body));
    return { data: { ticket: { ...ticket, transfer_count: 1, holder_email: recipient } } };
  });
  const { workspacePage } = await import('../public/workspace.js?fixture=transfer');
  const render = () => workspacePage(path, async () => actor);
  t.mock.method(globalThis, 'FormData', function (form) { return Object.entries(form.fields); });
  const submit = async (action, fields = {}) => {
    const form = { dataset: { workForm: action }, fields, querySelectorAll: () => [] };
    await ui.docEvents.submit({ preventDefault() {}, target: { closest: () => form } });
  };
  assert.match(await render(), /transfer-review/);
  await submit('transfer-review', { to_email: recipient });
  actor = { kind: 'named', guest: 'other-tag' };
  assert.doesNotMatch(await render(), /transfer-confirm|next@fixture/);
  actor = named;
  await render();
  await submit('transfer-review', { to_email: recipient });
  assert.match(await render(), /transfer-confirm/);
  assert.equal(writes.length, 0);
  await submit('transfer-confirm');
  assert.deepEqual(writes, [{ to_email: recipient }]);
  assert.equal(ui.address.hash, '#/orders');
});

test('a rejected recovered promo reopens the submitted seats and quantities for the same buyer', async t => {
  const balcony = { ...tier, id: 'balcony', seated: true };
  const items = [item, { ticket_type_id: balcony.id, seats: ['B2'] }];
  const attempt = { key: 'returned-buyer', items, promo_code: 'EARLY20', guest: named.guest };
  const bodies = [];
  const ui = surface(t, '/event/fair', async (path, opts) => {
    if (path === '/local/events/fair') return { data: { event: { ...event, tax_rate_bps: 0 }, tickets: [tier, balcony] } };
    if (path === '/local/session') return { data: named };
    assert.equal(path, '/local/events/fair/orders');
    bodies.push(JSON.parse(opts.body));
    return bodies.length === 1 ? { status: 409, data: { error: 'invalid_promo_code' } } :
      { data: { order: { id: 'replacement' } } };
  });
  ui.tab.setItem('gatehouse.reservation.fair.' + named.guest, JSON.stringify(attempt));
  ui.local.setItem('gatehouse.account-change', 'same-account-new-login');
  await import('../public/app.js?fixture=promo-rejected-after-login');
  await nextTurn();
  assert.match(ui.main.html, /Check my reservation/);
  await ui.click('reserve');
  assert.match(ui.notice.textContent, /Edit the code/);
  for (const expected of ['B2', 'EARLY20', 'Choose seats', 'Reserve tickets']) assert.ok(ui.main.html.includes(expected));
  assert.doesNotMatch(ui.main.html, /Check my reservation| readonly/);
  ui.input('promo_code', 'valid20');
  await ui.click('reserve');
  assert.deepEqual(bodies[0], attempt);
  assert.deepEqual(bodies[1].items, items);
  assert.notEqual(bodies[1].key, attempt.key);
  assert.equal(bodies[1].promo_code, 'VALID20');
  assert.equal(bodies[1].guest, named.guest);
});

test('a late sale acknowledgement consumes the booked seat cart and preserves the other event’s promo', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const sent = [];
  const balcony = { ...tier, id: 'balcony', seated: true };
  const ui = surface(t, '/event/fair', async (path, opts) => {
    if (path === '/local/session') return { data: named };
    if (path.endsWith('/orders')) {
      sent.push(JSON.parse(opts.body));
      if (sent.length === 1) { started.resolve(); await finish.promise; }
      return { data: { order: { id: 'held' } } };
    }
    const id = path.split('/').pop();
    return { data: { event: { ...event, id, tax_rate_bps: 0 }, tickets: id === 'fair' ? [tier, balcony] : [tier] } };
  });
  ui.local.setItem('gatehouse.account', 'signed-in');
  await import('../public/app.js?fixture=late-sale');
  await nextTurn();
  ui.input('promo_code', 'FIRST20');
  await ui.seatLink();
  const { restoreSeatChoice } = await import('../public/seats.js');
  restoreSeatChoice('fair', { ticket_type_id: 'balcony', seats: ['B2'] }, named.guest);
  const go = async id => { ui.address.hash = '/event/' + id; ui.events.hashchange(); await nextTurn(); };
  await go('fair');
  assert.match(ui.main.html, /FIRST20/);
  const sale = ui.click('reserve');
  await started.promise;
  await go('other');
  ui.input('promo_code', 'SECOND20');
  finish.resolve();
  await sale;
  assert.equal(ui.address.hash, '#/event/other');
  await ui.click('reserve');
  assert.deepEqual(sent.map(body => body.promo_code), ['FIRST20', 'SECOND20']);
  await go('fair');
  assert.doesNotMatch(ui.main.html, /FIRST20|B2|Check my reservation/);
  assert.match(ui.main.html, /data-action="reserve" disabled/);
});

for (const detailReady of [true, false]) {
  test('returning to general admission keeps the same reservation when success arrives ' +
    (detailReady ? 'after' : 'before') + ' the returning basket renders', async t => {
    const started = Promise.withResolvers(), acknowledgement = Promise.withResolvers();
    const returnDetails = Promise.withResolvers();
    const attempts = [], holds = new Map();
    let fairVisits = 0;
    const ui = surface(t, '/event/fair', async (path, opts) => {
      if (path === '/local/session') return { data: named };
      if (path === '/local/events/fair/orders') {
        assert.equal(opts.headers.get('x-gatehouse-expect-actor'), named.guest);
        const body = JSON.parse(opts.body);
        attempts.push(body);
        if (!holds.has(body.key)) holds.set(body.key, 'hold-' + holds.size);
        if (attempts.length === 1) {
          started.resolve();
          await acknowledgement.promise;
        }
        return { data: { order: { id: holds.get(body.key) } } };
      }
      assert.ok(['/local/events/fair', '/local/events/other'].includes(path));
      if (path === '/local/events/fair' && ++fairVisits === 2) await returnDetails.promise;
      return { data: { event: { ...event, id: path.split('/').pop() }, tickets: [tier] } };
    });
    ui.local.setItem('gatehouse.account', 'signed-in');
    await import('../public/app.js?fixture=return-to-general-admission-' + detailReady);
    await nextTurn();
    const sale = ui.click('reserve');
    await started.promise;
    const go = async id => { ui.address.hash = '/event/' + id; ui.events.hashchange(); await nextTurn(); };
    await go('other');
    assert.doesNotMatch(ui.main.html, /Check my reservation/);
    if (detailReady) returnDetails.resolve();
    await go('fair');
    assert.match(ui.main.html, detailReady ? /Check my reservation/ : /Loading/);
    acknowledgement.resolve();
    await sale;
    returnDetails.resolve();
    await nextTurn();
    assert.equal(ui.address.hash, '#/event/fair');
    assert.match(ui.main.html, /Check my reservation/);
    await ui.click('reserve');
    assert.equal(ui.address.hash, '#/order/hold-0');
    assert.deepEqual(attempts, [attempts[0], attempts[0]]);
    assert.equal(holds.size, 1);
    assert.equal(ui.tab.length, 0);
    await go('fair');
    assert.match(ui.main.html, /data-action="reserve" >Reserve tickets/);
    assert.doesNotMatch(ui.main.html, /Check my reservation/);
  });
}

test('a late seat rejection restores the editable cart only for its original buyer and event', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const balcony = { ...tier, id: 'balcony', seated: true };
  const items = [{ ...item, quantity: 2 }, { ticket_type_id: 'balcony', seats: ['B2', 'B1'] }];
  const attempt = { key: 'original', items, promo_code: 'MIXED20', guest: named.guest };
  const sent = [];
  let actor = named;
  const ui = surface(t, '/event/fair', async (path, opts) => {
    if (path === '/local/session') return { data: actor };
    if (path === '/local/events/fair/orders') {
      sent.push(JSON.parse(opts.body));
      if (sent.length === 1) {
        started.resolve();
        await finish.promise;
        return { status: 409, data: { error: 'seat_unavailable' } };
      }
      return { data: { order: { id: 'newhold' } } };
    }
    return { data: { event: { ...event, id: path.split('/').pop(), tax_rate_bps: 0 }, tickets: [tier, balcony] } };
  });
  const go = async id => { ui.address.hash = '/event/' + id; ui.events.hashchange(); await nextTurn(); };
  ui.local.setItem('gatehouse.account', 'signed-in');
  ui.tab.setItem('gatehouse.reservation.fair.' + named.guest, JSON.stringify(attempt));
  await import('../public/app.js?fixture=late-rejection');
  await nextTurn();
  const retry = ui.click('reserve');
  await started.promise;
  await go('other');
  finish.resolve();
  await retry;
  assert.equal(ui.address.hash, '#/event/other');
  assert.doesNotMatch(ui.main.html, /MIXED20|B2, B1/);
  actor = { kind: 'named', guest: 'sam-tag' };
  await go('fair');
  assert.doesNotMatch(ui.main.html, /MIXED20|B2, B1/);
  actor = named;
  await go('fair');
  assert.match(ui.main.html, /MIXED20/);
  assert.match(ui.main.html, /B2, B1/);
  assert.match(ui.notice.textContent, /seat is no longer available/);
  assert.doesNotMatch(ui.main.html, /Check my reservation| readonly/);
  await ui.click('reserve');
  assert.notEqual(sent[1].key, attempt.key);
  assert.deepEqual({ ...sent[1], key: attempt.key }, attempt);
});

test('a late rejection preserves another buyer’s current promo on the same event', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const attempt = { key: 'first-buyer', items: [item], promo_code: 'FIRST20', guest: named.guest };
  const sent = [];
  let actor = named;
  const ui = surface(t, '/event/fair', async (path, opts) => {
    if (path === '/local/session') return { data: actor };
    if (path === '/local/events/fair') return { data: { event: { ...event, tax_rate_bps: 0 }, tickets: [tier] } };
    assert.equal(path, '/local/events/fair/orders');
    sent.push(JSON.parse(opts.body));
    if (sent.length === 1) {
      started.resolve();
      await finish.promise;
      return { status: 409, data: { error: 'invalid_promo_code' } };
    }
    return { data: { order: { id: 'second-order' } } };
  });
  ui.local.setItem('gatehouse.account', 'signed-in');
  ui.tab.setItem('gatehouse.reservation.fair.' + named.guest, JSON.stringify(attempt));
  await import('../public/app.js?fixture=delayed-account-rejection');
  await nextTurn();
  const retry = ui.click('reserve');
  await started.promise;
  actor = { kind: 'named', guest: 'sam-tag' };
  ui.local.setItem('gatehouse.account-change', 'switched');
  ui.events.storage({ key: 'gatehouse.account-change' });
  await nextTurn();
  ui.input('promo_code', 'SECOND20');
  finish.resolve();
  await retry;
  await ui.click('reserve');
  assert.equal(sent[1].guest, actor.guest);
  assert.equal(sent[1].promo_code, 'SECOND20');
  assert.equal(JSON.parse(ui.tab.getItem('gatehouse.reservation.fair.' + named.guest)).rejection, 'invalid_promo_code');
});
