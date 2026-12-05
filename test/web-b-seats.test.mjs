import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const listeners = new Map();
const storage = () => {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: key => entries.delete(key),
    key: index => [...entries.keys()][index],
    get length() { return entries.size; },
  };
};
globalThis.document = { addEventListener: (name, fn) => listeners.set(name, fn) };
const { seatPage, seatAction, seatChoice, clearSeatChoice, seatTypeFields, readSeatType } =
  await import('../public/seats.js');

beforeEach(() => {
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  globalThis.location = { hash: '#/seats/show/balcony' };
});

function hostForm(quantity, seats) {
  const controls = { quantity: { value: quantity }, seats: { value: seats } };
  return { elements: { namedItem: name => controls[name] } };
}

test('host creation accepts capacity or labels and preserves the first spelling and order', () => {
  assert.match(seatTypeFields(), /name="quantity"/);
  assert.match(seatTypeFields(), /name="seats"/);
  assert.deepEqual(readSeatType(hostForm('120', '')), { quantity: 120 });
  assert.deepEqual(readSeatType(hostForm('', 'Bal-3, A12\nb4')), { seats: ['Bal-3', 'A12', 'b4'] });
  const labels = Array.from({ length: 5000 }, (_, i) => 'B' + i);
  assert.deepEqual(readSeatType(hostForm('', labels.join('\n'))), { seats: labels });
  for (const inputs of [['', ''], ['1', 'A1'], ['0', ''], ['1.5', ''], ['1000001', ''],
    ['', 'Bal-3,bal-3'], ['', 'B_1'], ['', 'ABCDEFGHIJK'], ['', labels.concat('MORE').join('\n')]]) {
    assert.throws(() => readSeatType(hostForm(...inputs)), error => Boolean(error.publicMessage));
  }
});

function fixture({ status = 'published', role = 'visitor', seated = true, rows, denied } = {}) {
  const calls = [];
  const seats = rows ?? [
    { label: 'BaL-3', status: 'available' }, { label: 'A12', status: 'held' },
    { label: 'B4', status: 'sold' }, { label: 'A2', status: 'available' },
  ];
  return {
    calls, seats, role,
    async session() { return { guest: 'matinee-buyer' }; },
    async api(path) {
      calls.push(path);
      if (denied) throw Object.assign(new Error('Unavailable'), { status: denied });
      return { event: { id: 'show', status, title: 'Friday matinee', starts_at: '2099-01-01T12:00:00Z' },
        ticket_types: [{ id: 'balcony', name: 'Balcony', seated, max_per_order: 1 }] };
    },
    async list(path) { calls.push(path); return seats; },
  };
}
const pageContexts = new Map();
async function open(ctx) {
  const html = await seatPage(ctx, 'show', 'balcony');
  pageContexts.set(html.match(/data-seat-map="(\d+)"/)[1], ctx);
  return html;
}

async function submit(html, ...labels) {
  const output = { textContent: '' };
  const form = {
    dataset: { seatMap: html.match(/data-seat-map="(\d+)"/)[1] }, isConnected: true,
    closest: () => form,
    querySelectorAll: () => labels.map(value => ({ value, checked: true })),
    querySelector: () => output,
  };
  try {
    const result = await seatAction(pageContexts.get(form.dataset.seatMap), 'seat-select', form);
    if (result?.go) location.hash = result.go;
  } catch (error) { output.textContent = error.publicMessage; }
  return output.textContent;
}

test('visitor and staff see public seats in creation order and status in text', async () => {
  for (const role of ['visitor', 'staff']) {
    const ctx = fixture({ role });
    const html = await open(ctx);
    assert.deepEqual(ctx.calls, ['events/show', 'events/show/ticket-types/balcony/seats']);
    assert.match(html, /Friday matinee/);
    assert.match(html, /Balcony/);
    assert.match(html, /BaL-3[\s\S]*A12[\s\S]*On hold[\s\S]*B4[\s\S]*Sold[\s\S]*A2/);
    assert.equal((html.match(/ disabled/g) || []).length, 2);
  }
});

test('denied reads, drafts and unseated types never expose seat inventory', async () => {
  for (const options of [{ denied: 403, role: 'staff' }, { denied: 404 },
    { status: 'draft', role: 'owner' }, { seated: false }]) {
    const ctx = fixture(options);
    await assert.rejects(open(ctx));
    assert.deepEqual(ctx.calls, ['events/show']);
  }
});

test('saving uses canonical available labels, enforces the limit, and returns isolated copies', async () => {
  let html = await open(fixture());
  assert.match(await submit(html, 'BaL-3', 'A2'), /1/);
  assert.match(await submit(html, 'A12'), /available/i);
  assert.deepEqual(seatChoice('show', 'balcony'), []);
  await submit(html, 'BaL-3');
  const choice = seatChoice('show', 'balcony');
  choice.pop();
  assert.deepEqual(seatChoice('show', 'balcony'), ['BaL-3']);
  assert.deepEqual(seatChoice('other', 'balcony'), []);
  assert.deepEqual(seatChoice('show', 'floor'), []);
  html = await open(fixture());
  assert.match(html, /value="BaL-3" checked/);
  clearSeatChoice('show', 'balcony');
  assert.deepEqual(seatChoice('show', 'balcony'), []);
});

test('map refresh removes unavailable seats and a released seat can be selected again', async () => {
  const ctx = fixture();
  await submit(await open(ctx), 'BaL-3');
  ctx.seats[0].status = 'held';
  await open(ctx);
  assert.deepEqual(seatChoice('show', 'balcony'), []);
  ctx.seats[0].status = 'sold';
  assert.match(await submit(await open(ctx), 'BaL-3'), /available/i);
  ctx.seats[0].status = 'available';
  await submit(await open(ctx), 'BaL-3');
  assert.deepEqual(seatChoice('show', 'balcony'), ['BaL-3']);
});

test('a changed account or restarted guest session cannot read the previous selection', async () => {
  const html = await open(fixture());
  await submit(html, 'BaL-3');
  localStorage.setItem('gatehouse.account-change', 'new-account');
  assert.deepEqual(seatChoice('show', 'balcony'), []);
  await submit(html, 'A2');
  assert.deepEqual(seatChoice('show', 'balcony'), []);
  await submit(await open(fixture()), 'A2');
  const restarted = fixture();
  restarted.session = async () => ({ guest: 'replacement-buyer' });
  await open(restarted);
  assert.deepEqual(seatChoice('show', 'balcony'), []);
});

test('two simultaneous map reads retain only the newer interactive form', async () => {
  const first = fixture();
  let finish;
  first.list = () => new Promise(resolve => { finish = () => resolve(first.seats); });
  const slow = open(first);
  await Promise.resolve();
  const latest = await open(fixture());
  await submit(latest, 'A2');
  finish();
  await assert.rejects(slow, { code: 'not_found' });
  await submit(latest, 'BaL-3');
  assert.deepEqual(seatChoice('show', 'balcony'), ['BaL-3']);
});

test('a restored form cannot save seats to a replacement buyer with the same account revision', async () => {
  const ctx = fixture();
  await submit(await open(ctx), 'A2');
  const restored = await open(ctx);
  assert.match(restored, /value="A2" checked/);
  ctx.session = async () => ({ guest: 'replacement-buyer' });
  assert.match(await submit(restored, 'A2'), /session changed/i);
  assert.deepEqual(seatChoice('show', 'balcony', 'replacement-buyer'), []);
});

test('a public map remains readable when resolving an old saved session fails', async () => {
  const ctx = fixture();
  await submit(await open(ctx), 'A2');
  ctx.session = async () => { throw Object.assign(new Error('Expired'), { status: 401 }); };
  const html = await open(ctx);
  assert.match(html, /Balcony/);
  assert.doesNotMatch(html, /value="A2" checked/);
  assert.deepEqual(seatChoice('show', 'balcony'), []);
});

test('a stale map cannot navigate or write after a different map opens', async () => {
  const first = fixture();
  const html = await open(first);
  let finish;
  first.session = () => new Promise(resolve => { finish = () => resolve({ guest: 'first' }); });
  const saving = submit(html, 'BaL-3');
  const second = fixture();
  const fresh = await open(second);
  await submit(fresh, 'A2');
  finish();
  await saving;
  assert.deepEqual(seatChoice('show', 'balcony'), ['A2']);
});

test('owner and covered staff creation send seats without quantity through the host action', async t => {
  const { eventAction } = await import('../public/host-events.js');
  t.mock.method(globalThis, 'FormData', function (form) { return Object.entries(form.fields); });
  const form = hostForm('', 'BaL-3, A12');
  form.fields = { event_id: 'show', name: 'Balcony', price: '10', quantity: '', seats: 'BaL-3, A12' };
  const calls = [];
  const ctx = {
    org: { id: 'box-office' },
    async api(path, { method, body }) {
      calls.push({ path, method, body });
      if (path !== 'orgs/box-office/events/show/ticket-types')
        throw Object.assign(new Error('Event unavailable'), { status: 404 });
    },
  };
  for (ctx.role of ['owner', 'staff']) {
    await eventAction(ctx, 'event-ticket-create', form);
    assert.deepEqual(calls.at(-1), { path: 'orgs/box-office/events/show/ticket-types', method: 'POST',
      body: { name: 'Balcony', price_cents: 1000, max_per_order: 10, seats: ['BaL-3', 'A12'] } });
  }
  form.fields.event_id = 'outside-team';
  await assert.rejects(eventAction(ctx, 'event-ticket-create', form), { status: 404 });
  for (ctx.role of ['buyer', undefined]) {
    await assert.rejects(eventAction(ctx, 'event-ticket-create', form), /role/);
  }
  assert.equal(calls.length, 3);
});

test('a full 5,000-seat map groups seats without changing label order', async () => {
  const rows = Array.from({ length: 5000 }, (_, i) => ({ label: 'M' + (i + 1), status: 'available' }));
  const html = await open(fixture({ rows }));
  assert.equal((html.match(/<details/g) || []).length, 50);
  assert.deepEqual([...html.matchAll(/name="seat" value="([^"]+)"/g)].map(m => m[1]), rows.map(r => r.label));
});

test('the selection count announces the limit and keeps the earlier checkbox selected', async () => {
  const html = await open(fixture());
  const message = { textContent: '' };
  const first = { checked: true };
  const next = { name: 'seat', checked: true, closest: () => form };
  const form = {
    dataset: { seatMap: html.match(/data-seat-map="(\d+)"/)[1] },
    querySelectorAll: () => [first, next].filter(i => i.checked),
    querySelector: () => message,
  };
  listeners.get('change')({ target: next });
  assert.equal(first.checked, true);
  assert.equal(next.checked, false);
  assert.match(message.textContent, /up to 1 seat/);
});

test('a temporary session failure leaves a draft recoverable by the same buyer', async () => {
  const ctx = fixture();
  await submit(await open(ctx), 'BaL-3');
  const session = ctx.session;
  ctx.session = async () => { throw Object.assign(new Error('Busy'), { status: 503 }); };
  assert.doesNotMatch(await open(ctx), /value="BaL-3" checked/);
  assert.deepEqual(seatChoice('show', 'balcony'), []);
  ctx.session = session;
  assert.match(await open(ctx), /value="BaL-3" checked/);
});

test('the first seat selection on a known account requires the actor that opened the map', async () => {
  localStorage.setItem('gatehouse.account', 'signed-in');
  const ctx = fixture();
  const page = await open(ctx);
  assert.equal(ctx.actor.guest, 'matinee-buyer');
  ctx.session = async () => ({ guest: 'replacement-buyer' });
  assert.match(await submit(page, 'A2'), /session changed/i);
  assert.deepEqual(seatChoice('show', 'balcony', 'replacement-buyer'), []);
});
