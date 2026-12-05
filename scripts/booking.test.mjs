import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAttempt,
  countTickets,
  available,
  availablePrices,
  expired,
  saveDraft,
  readDraft,
  clearDraft,
} from '../public/booking.js';
const now = Date.parse('2026-12-05T18:00:00Z');
const open = { id: 'paid', remaining: 10, max_per_order: 4, price_cents: 1800 };
const event = {
  starts_at: '2026-12-11T22:00:00Z',
  types: [{ ...open, id: 'free', remaining: 0, price_cents: 0 }, open],
};
test('only prices for selectable ticket types are advertised', () => {
  assert.deepEqual(availablePrices(event, now), [1800]);
  assert.deepEqual(availablePrices(event, Date.parse(event.starts_at)), []);
});
test('starting, closing and expiry use current time', () => {
  assert.equal(available({ ...open, sales_end: new Date(now).toISOString() }, event, now), 0);
  assert.equal(
    available({ ...open, sales_start: new Date(now + 1000).toISOString() }, event, now),
    0,
  );
  assert.equal(available(open, event, now), 4);
  assert.equal(expired({ status: 'pending', expires_at: new Date(now).toISOString() }, now), true);
});
test('only positive numeric quantities pass, and known fields pass downstream', () => {
  assert.throws(() => normalizeAttempt(null));
  assert.throws(() =>
    normalizeAttempt({ key: 'a', items: [{ ticket_type_id: 'paid', quantity: 1.5 }] }),
  );
  assert.deepEqual(
    normalizeAttempt({
      key: 'a',
      items: [{ ticket_type_id: 'paid', quantity: 2, notes: 'Friday' }],
    }),
    { key: 'a', items: [{ ticket_type_id: 'paid', quantity: 2 }] },
  );
  assert.throws(() => countTickets([{ quantity: '2' }]));
  assert.equal(countTickets([{ quantity: 1 }, { quantity: 2 }]), 3);
});
test('uncertain creation reuses the exact attempt across page lifetimes', () => {
  const entries = new Map(),
    storage = {
      getItem: (k) => entries.get(k),
      setItem: (k, v) => entries.set(k, v),
      removeItem: (k) => entries.delete(k),
    };
  const attempt = {
    guest: 'test-guest',
    key: 'weekend-choice',
    items: [{ ticket_type_id: 'paid', quantity: 2 }],
  };
  saveDraft(storage, 'event', attempt);
  assert.deepEqual(readDraft(storage, 'event', attempt.guest), attempt);
  clearDraft(storage, 'event', attempt.guest);
  assert.equal(readDraft(storage, 'event', attempt.guest), null);
});

test('a booking accepts all 101 independently selectable ticket tiers',()=>{
  const items=Array.from({length:101},(_,i)=>({ticket_type_id:'tier-'+i,quantity:1}));
  assert.equal(normalizeAttempt({key:'many-tiers',items}).items.length,101);
});

function storageFixture() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key: i => [...values.keys()][i],
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

test('two returning accounts retain separate exact attempts, including an older saved draft', async () => {
  const { hasDraft } = await import('../public/booking.js');
  const storage = storageFixture();
  const alex = { guest: 'alex', key: 'first', items: [{ ticket_type_id: 'floor', quantity: 2 }] };
  const jo = { guest: 'jo', key: 'second', items: [{ ticket_type_id: 'balcony', quantity: 1 }] };
  storage.setItem('gatehouse.reservation.show', JSON.stringify(alex));
  assert.equal(hasDraft(storage, 'show'), true);
  assert.equal(readDraft(storage, 'show', jo.guest), null);
  saveDraft(storage, 'show', jo);
  assert.deepEqual(readDraft(storage, 'show', alex.guest), alex);
  clearDraft(storage, 'show', alex.guest);
  assert.deepEqual(readDraft(storage, 'show', jo.guest), jo);
});

test('two tabs can only check an ambiguous payment or cancellation until a terminal receipt', async () => {
  const { reconcilePayment, submitOrderAction } = await import('../public/booking.js');
  for (const action of ['pay', 'cancel']) {
    const shared = storageFixture(), firstTab = storageFixture(), secondTab = storageFixture();
    const order = { id: 'booking', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() };
    // Queue callbacks with the exclusivity of a browser's per-origin Web Lock.
    let tail = Promise.resolve(), writes = 0;
    const locks = { request(_, callback) { const next = tail.then(callback); tail = next.catch(() => {}); return next; } };
    const lost = () => { writes++; throw Error('lost reply'); };
    const submit = (tab, act, send = lost) => submitOrderAction({ shared, tab, locks, order, action: act, send });
    const first = submit(firstTab, action);
    const concurrent = submit(secondTab, 'pay');
    await assert.rejects(first, /lost reply/);
    await concurrent;
    reconcilePayment(shared, order);
    await submit(secondTab, 'pay');
    await submit(firstTab, 'cancel');
    reconcilePayment(shared, { ...order, status: 'paid' });
    await submit(firstTab, 'pay');
    assert.equal(writes, 1);
  }
});

test('an old tab payment marker migrates and a definite decline permits a fresh confirmation', async () => {
  const { paymentState, reconcilePayment, submitOrderAction } = await import('../public/booking.js');
  const shared = storageFixture(), tab = storageFixture();
  tab.setItem('gatehouse.payment.previous', 'checking');
  assert.equal(paymentState(shared, tab, 'previous'), 'checking');
  assert.equal(paymentState(shared, storageFixture(), 'previous'), 'checking');
  const options = { shared, tab, locks: { request: (_, f) => f() }, action: 'pay',
    order: { id: 'current', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() } };
  await assert.rejects(submitOrderAction({ ...options, send: async () => { throw Object.assign(new Error(), { code: 'payment_declined' }); } }));
  assert.equal(paymentState(shared, tab, 'current'), null);
  await submitOrderAction({ ...options, send: async () => ({ order: { status: 'paid' } }) });
  assert.equal(paymentState(shared, tab, 'current'), 'settled');
  reconcilePayment(shared, { id: 'elsewhere', status: 'cancelled' });
  assert.equal(paymentState(shared, tab, 'elsewhere'), 'settled');
});
