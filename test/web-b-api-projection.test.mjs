import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { checkReservationItems, orderView } from '../bridge.mjs';
import { routeFor, demoWebhook } from '../local-api.mjs';
import { createHandler, origin } from '../server.mjs';
import { SessionStore } from '../server-session.mjs';

const promos = '/orgs/studio/events/matinee/promo-codes';
const seats = '/events/matinee/ticket-types/boxes/seats';
const transfer = '/tickets/admission/transfer';
const line = { ticket_type_id: 'boxes', seats: ['Box-B', 'Box-A'] };
const totals = { subtotal_cents: 202, discount_cents: 50, fees_cents: 48, tax_cents: 26, total_cents: 226 };
const sale = {
  id: 'purchase', user_id: 'buyer', event_id: 'matinee', status: 'pending',
  items: [{ ...line, quantity: 2, unit_price_cents: 101 }], ...totals,
};

test('six B operations and only their documented methods are routed', () => {
  for (const [path, methods] of [[promos, ['POST', 'GET']], [promos + '/offer', ['PATCH']],
    [seats, ['GET']], ['/tickets/admission', ['GET']], [transfer, ['POST']]]) {
    for (const verb of ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'])
      assert.equal(Boolean(routeFor(verb, path)), methods.includes(verb), verb + ' ' + path);
  }
});

test('seat lines preserve labels and reject ambiguous or duplicate claims across lines', () => {
  checkReservationItems([line, { ticket_type_id: 'floor', quantity: 1 }]);
  checkReservationItems([line, { ...line, ticket_type_id: 'balcony' }]);
  for (const items of [[{ ...line, quantity: 2 }], [{ ...line, seats: [] }], [{ ...line, seats: ['A 2'] }],
    [line, { ...line, seats: ['BOX-B'] }], [{ ...line, price_paid_cents: 0 }]]) {
    assert.throws(() => checkReservationItems(items), { status: 400, code: 'validation_error' });
  }
});

test('project recorded order amounts and seats, including a zero total', () => {
  assert.deepEqual(orderView(sale).items[0].seats, line.seats);
  for (const [field, value] of Object.entries(totals)) assert.equal(orderView(sale)[field], value);
  assert.equal(orderView({ ...sale, discount_cents: 202, fees_cents: 0, tax_cents: 0, total_cents: 0 }).total_cents, 0);
});

// Drive the actual request handler with streams. The injected service owns all
// state in each test. No URL is fetched and no HTTP listener is started.
function harness(t, service) {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const calls = [];
  const faults = [];
  t.after(() => assert.deepEqual(faults, []));
  const actors = new Map();
  const handler = createHandler({ sessions, fetcher: async (url, init) => {
    const { pathname, search, origin: upstreamOrigin } = new URL(url);
    assert.equal(upstreamOrigin, 'http://127.0.0.1:18481');
    const path = pathname.slice(4);
    const body = init.body && JSON.parse(init.body);
    if (path === '/auth/login') {
      const id = body.email.split('@')[0];
      const token = randomBytes(24).toString('hex');
      const user = { id, email: body.email };
      actors.set('Bearer ' + token, user);
      return Response.json({ user, token });
    }
    const user = actors.get(init.headers.Authorization);
    if (path === '/me') return user ? Response.json({ user }) : denied(401, 'unauthenticated');
    const call = { path, query: search, method: init.method, key: init.headers['Idempotency-Key'], user, body };
    calls.push(call);
    try { return await service(call); }
    catch (error) { faults.push(error.message); throw error; }
  } });
  function browser() {
    const proof = randomBytes(32).toString('hex');
    let cookie = '';
    return async (method, url, body, headers = {}) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
        method, url, headers: { host: new URL(origin).host, origin, cookie, 'x-gatehouse-browser': proof,
          ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      });
      const fields = new Map(), bytes = [];
      const res = Object.assign(new Writable({ write(chunk, _, done) { bytes.push(chunk); done(); } }), {
        statusCode: 200,
        setHeader: (key, value) => fields.set(key.toLowerCase(), value),
        getHeader: key => fields.get(key.toLowerCase()),
      });
      await handler(req, res);
      for (const header of fields.get('set-cookie') ?? []) cookie = header.split(';')[0];
      const raw = Buffer.concat(bytes).toString();
      return { status: res.statusCode, data: raw && JSON.parse(raw), fields };
    };
  }
  async function login(id) {
    const request = browser();
    assert.equal((await request('POST', '/local/api/auth/login', {
      email: id + '@fixture.invalid', password: 'fixture password',
    })).status, 200);
    return request;
  }
  return { browser, login, calls };
}
const denied = (status, code) => Response.json({ error: { code } }, { status });
const ok = (body, status = 200) => Response.json(body, { status });
const official = path => '/local/api' + path;

test('published seat map is public and limited to seat state; promo forms use the scoped actor on each request', async t => {
  let published = false, staffCovered = true;
  let promo;
  const { browser, login, calls } = harness(t, ({ method, path, query, user, body }) => {
    if (path === seats) {
      assert.equal(user, undefined);
      assert.equal(query, '?limit=1&cursor=Box%2BA');
      return published ? ok({ items: [{ label: 'Box-A', status: 'available', holder_email: 'private' }], next_cursor: null })
        : denied(404, 'not_found');
    }
    assert.ok(path === promos || path === promos + '/offer');
    if (user.id !== 'owner' && !(user.id === 'staff' && staffCovered)) return denied(404, 'not_found');
    if (method === 'POST') {
      promo = { ...body, code: body.code.toUpperCase(), id: 'offer', redemptions: 0, private_note: 'fixture' };
      return ok({ promo_code: promo }, 201);
    }
    if (method === 'PATCH') Object.assign(promo, body);
    if (method === 'GET' && query === '?limit=100')
      return ok({ items: [{ ...promo, id: 'earlier' }], next_cursor: 'page+B' });
    return ok(method === 'PATCH' ? { promo_code: promo } : { items: [promo], next_cursor: null });
  });
  const anonymous = browser(), owner = await login('owner'), staff = await login('staff'), buyer = await login('buyer');
  const map = official(seats) + '?limit=1&cursor=Box%2BA';
  assert.equal((await anonymous('GET', map)).status, 404);
  published = true;
  assert.deepEqual((await owner('GET', map)).data, { items: [{ label: 'Box-A', status: 'available' }], next_cursor: null });
  const collection = official(promos), edit = collection + '/offer';
  const form = { code: 'Show-25', discount_type: 'percent', discount_value: 25, max_redemptions: 1, ticket_type_ids: ['boxes'] };
  const created = await owner('POST', collection, form);
  assert.equal(created.status, 201);
  assert.equal(created.data.promo_code.code, 'SHOW-25');
  assert.ok(!Object.hasOwn(created.data.promo_code, 'private_note'));
  assert.equal((await staff('PATCH', edit, { active: false })).data.promo_code.active, false);
  assert.equal((await owner('GET', collection)).data.items[0].active, false);
  for (const [method, path, body] of [['GET', collection], ['POST', collection, form], ['PATCH', edit, { active: true }]]) {
    assert.equal((await anonymous(method, path, body)).status, 401);
    assert.equal((await buyer(method, path, body)).status, 404);
    staffCovered = false;
    assert.equal((await staff(method, path, body)).status, 404);
  }
  const previous = calls.filter(c => c.method === 'PATCH').length;
  assert.equal((await owner('PATCH', edit, { discount_value: 2 })).status, 400);
  assert.ok(calls.some(c => c.path === promos && c.query === '?limit=100&cursor=page%2BB'));
  assert.equal((await owner('PATCH', collection + '/missing', { discount_value: 2 })).status, 404);
  assert.equal((await buyer('PATCH', edit, { discount_value: 2 })).status, 404);
  assert.equal(calls.filter(c => c.method === 'PATCH').length, previous);
  assert.equal(promo.active, false);
});

test('event and type forms forward tax, fee and seat capacity and expose the current public values', async t => {
  const eventPath = '/orgs/studio/events/matinee', typesPath = eventPath + '/ticket-types';
  const event = { id: 'matinee', tax_rate_bps: 0 }, type = { id: 'boxes', remaining: 2 };
  const { login, browser, calls } = harness(t, ({ method, path, body, user }) => {
    if (path === '/events/matinee') return ok({ event, ticket_types: [type] });
    if (user?.id !== 'owner') return denied(404, 'not_found');
    if (method === 'GET') return ok({ event, ticket_types: [type] });
    if (path === eventPath || path === '/orgs/studio/events') {
      Object.assign(event, body);
      return ok({ event }, method === 'POST' ? 201 : 200);
    }
    assert.ok(path === typesPath || path === typesPath + '/boxes');
    if (path === typesPath) Object.assign(type, { seated: true, quantity: body.seats.length });
    Object.assign(type, body);
    return ok({ ticket_type: type }, method === 'POST' ? 201 : 200);
  });
  const host = await login('owner'), outsider = await login('other');
  const form = { title: 'Matinee', description: '', timezone: 'UTC', starts_at_local: '2030-01-10T12:00',
    ends_at_local: '2030-01-10T14:00', tax_rate_bps: 150, team_id: null };
  assert.equal((await host('POST', official('/orgs/studio/events'), form)).status, 201);
  assert.equal((await host('POST', official(typesPath), { name: 'Boxes', price_cents: 101, fee_cents: 24, seats: line.seats })).status, 201);
  assert.equal((await host('PATCH', official(eventPath), { tax_rate_bps: 1300 })).status, 200);
  assert.equal((await host('PATCH', official(typesPath + '/boxes'), { fee_cents: 42 })).status, 200);
  const view = (await browser()('GET', '/local/events/matinee')).data;
  assert.equal(view.event.tax_rate_bps, 1300);
  assert.deepEqual(view.tickets[0], { id: 'boxes', name: 'Boxes', price_cents: 101, fee_cents: 42,
    seated: true, quantity: 2, remaining: 2 });
  const before = calls.filter(c => c.method !== 'GET').length;
  for (const [method, path, body] of [['POST', '/orgs/studio/events', { ...form, tax_rate_bps: 2501 }],
    ['PATCH', eventPath, { tax_rate_bps: 2501 }],
    ['POST', typesPath, { seats: ['A', 'a'] }], ['PATCH', typesPath + '/boxes', { seats: ['B'] }],
    ['POST', typesPath, { seats: ['A'], quantity: 1 }], ['PATCH', typesPath + '/boxes', { fee_cents: -1 }]]) {
    assert.equal((await host(method, official(path), body)).status, 400);
    assert.equal((await outsider(method, official(path), body)).status, 404);
  }
  assert.equal(calls.filter(c => c.method !== 'GET').length, before);
  assert.equal((await host('PATCH', official(typesPath + '/missing'), { seats: ['B'] })).status, 404);
});

test('same-session seat and promo checkout forwards the key and values and surfaces a competing hold', async t => {
  let held;
  const replay = new Map();
  const { browser, login, calls } = harness(t, ({ path, body, user, key }) => {
    if (path === '/events/matinee') return ok({ event: { id: 'matinee' }, ticket_types: [] });
    assert.equal(path, '/events/matinee/orders');
    const normalized = JSON.stringify({ ...body, items: body.items.map(item => ({ ...item, seats: [...item.seats].sort() })) });
    const prior = replay.get(user.id + key);
    if (prior) return prior === normalized ? ok({ order: sale }, 201) : denied(409, 'idempotency_conflict');
    if (held) return denied(409, 'seat_unavailable');
    held = user.id;
    replay.set(user.id + key, normalized);
    return ok({ order: sale }, 201);
  });
  const buyer = await login('buyer'), rival = await login('rival'), local = '/local/events/matinee/orders';
  const session = async request => (await request('POST', '/local/session', { expectKind: 'named' })).data.guest;
  const [buyerTag, rivalTag] = await Promise.all([session(buyer), session(rival)]);
  const form = { items: [line], promo_code: 'Show-25', key: 'tuesday' };
  assert.equal((await browser()('POST', local, { ...form, guest: buyerTag })).status, 401);
  assert.equal((await rival('POST', local, { ...form, guest: buyerTag })).status, 409);
  const attempts = [[buyer, buyerTag], [rival, rivalTag]];
  const results = await Promise.all(attempts.map(([request, guest]) => request('POST', local, { ...form, guest })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(results.find(r => r.status === 409).data.error, 'seat_unavailable');
  const [winner] = attempts[results.findIndex(r => r.status === 200)];
  for (const [field, value] of Object.entries(totals))
    assert.equal(results.find(r => r.status === 200).data.order[field], value);
  const [forwarded] = calls.filter(c => c.path === '/events/matinee/orders');
  assert.deepEqual(forwarded.body, { items: [line], promo_code: 'Show-25' });
  assert.equal(forwarded.key, 'tuesday');
  const url = official('/events/matinee/orders'), headers = { 'idempotency-key': 'tuesday' };
  const same = { items: [{ ...line, seats: [...line.seats].reverse() }], promo_code: form.promo_code };
  assert.equal((await winner('POST', url, same, headers)).status, 201);
  assert.equal((await winner('POST', url, { ...same, promo_code: 'DIFFERENT' }, headers)).data.error.code, 'idempotency_conflict');
  const writes = calls.filter(c => c.path === '/events/matinee/orders').length;
  for (const extra of [{ total_cents: 0 }, { items: [{ ...line, quantity: 2 }] }, { promo_code: { code: 'FREE' } }])
    assert.equal((await winner('POST', url, { ...same, ...extra }, headers)).status, 400);
  assert.equal(calls.filter(c => c.path === '/events/matinee/orders').length, writes);
});

test('holder, receiver, buyer and host see the current ticket after transfer and refund', async t => {
  const ticket = { id: 'admission', order_id: sale.id, event_id: sale.event_id, ticket_type_id: 'boxes',
    holder_email: 'BUYER@fixture.invalid', seat: 'Box-A', transfer_count: 0, status: 'valid',
    price_paid_cents: 76, fee_cents: 24, tax_cents: 13, code: 'old-door-code' };
  const retained = { ...ticket, id: 'sibling', seat: 'Box-B', code: 'retained-code' };
  const tickets = [ticket, retained];
  const order = { ...sale, status: 'paid' };
  const roster = '/orgs/studio/events/matinee/attendees', refund = '/orgs/studio/orders/purchase/refunds';
  const { browser, login, calls } = harness(t, ({ path, user, method, body }) => {
    if (!user) return denied(401, 'unauthenticated');
    const held = ticket.holder_email.toLowerCase() === user.email;
    if (path === '/tickets/admission' || path === transfer) {
      if (!held) return denied(404, 'not_found');
      if (method === 'POST') {
        if (ticket.status === 'void') return denied(409, 'ticket_void');
        Object.assign(ticket, { holder_email: body.to_email, transfer_count: ticket.transfer_count + 1, code: 'new-door-code' });
      }
      return ok({ ticket });
    }
    if (path === '/me/tickets') return ok({ items: tickets.filter(t => t.holder_email.toLowerCase() === user.email), next_cursor: null });
    // Include full stored ticket rows here to exercise the adapter's buyer redaction.
    if (path === '/me/orders') return ok({ items: user.id === 'buyer' ? [{ ...order, tickets }] : [], next_cursor: null });
    if (path === '/orders/purchase') return ['buyer', 'owner'].includes(user.id)
      ? ok({ order, tickets }) : denied(404, 'not_found');
    if (path === roster && user.id === 'owner') return ok({ items: tickets, next_cursor: null });
    if (path === refund && user.id === 'owner') {
      ticket.status = 'void';
      ticket.refunded_cents = ticket.price_paid_cents + ticket.tax_cents;
      order.status = 'partially_refunded';
      return ok({ refund: { amount_cents: ticket.refunded_cents } }, 201);
    }
    return denied(404, 'not_found');
  });
  const buyer = await login('buyer'), receiver = await login('receiver'), host = await login('owner');
  const detail = official('/tickets/admission'), send = official(transfer);
  assert.equal((await browser()('GET', detail)).status, 401);
  assert.equal((await buyer('GET', detail)).data.ticket.code, 'old-door-code');
  assert.equal((await receiver('GET', detail)).status, 404);
  assert.equal((await host('POST', send, { unexpected: 'field' })).status, 404);
  assert.equal((await buyer('POST', send, { to_email: 'receiver@fixture.invalid', code: 'mine' })).status, 400);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  const simultaneous = await Promise.all([1, 2].map(() =>
    buyer('POST', send, { to_email: 'RECEIVER@fixture.invalid' })));
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 404]);
  const ack = simultaneous.find(r => r.status === 200).data.ticket;
  assert.equal(ack.id, ticket.id);
  assert.equal(ack.seat, 'Box-A');
  assert.equal(ack.transfer_count, 1);
  assert.ok(!Object.hasOwn(ack, 'code'));
  assert.equal((await buyer('GET', detail)).status, 404);
  assert.equal((await host('GET', detail)).status, 404);
  assert.equal((await receiver('GET', detail)).data.ticket.code, 'new-door-code');
  const buyerReceipt = (await buyer('GET', '/local/orders/purchase')).data;
  assert.deepEqual(buyerReceipt.order.tickets.map(t => [t.id, t.is_holder]), [['admission', false], ['sibling', true]]);
  assert.deepEqual(buyerReceipt.tickets, buyerReceipt.order.tickets);
  assert.deepEqual(buyerReceipt.tickets.filter(t => t.is_holder).map(t => t.id), ['sibling']);
  assert.ok(!JSON.stringify(buyerReceipt).includes('new-door-code'));
  assert.equal((await receiver('GET', official('/orders/purchase'))).status, 404);
  const buyerList = (await buyer('GET', official('/me/orders'))).data.items[0].tickets;
  const buyerDetail = (await buyer('GET', official('/orders/purchase'))).data.tickets;
  for (const rows of [buyerList, buyerDetail]) {
    assert.equal(rows[0].holder_email, 'RECEIVER@fixture.invalid');
    assert.ok(!Object.hasOwn(rows[0], 'code'));
    assert.equal(rows[1].code, 'retained-code');
  }
  assert.equal((await host('GET', official(roster))).data.items[0].code, 'new-door-code');
  assert.equal((await host('GET', official('/orders/purchase'))).data.tickets[0].code, 'new-door-code');
  assert.deepEqual((await buyer('GET', '/local/wallet')).data.tickets.map(t => t.id), ['sibling']);
  assert.equal((await receiver('GET', '/local/wallet')).data.tickets[0].seat, 'Box-A');
  assert.equal((await host('POST', official(refund), { ticket_ids: [ticket.id] })).data.refund.amount_cents, 89);
  const current = (await receiver('GET', detail)).data.ticket;
  assert.equal(current.status, 'void');
  assert.equal(current.refunded_cents, 89);
  assert.equal(current.fee_cents, 24);
  assert.equal((await receiver('POST', send, { to_email: 'buyer@fixture.invalid' })).data.error.code, 'ticket_void');
  assert.equal((await buyer('GET', '/local/orders/purchase')).data.order.status, 'partially_refunded');
});

test('a synthetic ticket.transferred delivery is acknowledged without session reads or upstream calls', async t => {
  const { browser, calls } = harness(t, () => assert.fail('Callback reached upstream'));
  const endpoint = new URL(demoWebhook);
  const result = await browser()('POST', endpoint.pathname, {
    type: 'ticket.transferred', data: { id: 'admission', seat: 'Box-A',
      from_email: 'buyer@fixture.invalid', to_email: 'receiver@fixture.invalid' },
  }, { host: endpoint.host, origin: undefined });
  assert.equal(result.status, 204);
  assert.equal(result.data, '');
  assert.deepEqual(calls, []);
});

test('a service that echoes seated lines produces a count without changing the financial snapshot', () => {
  const projected = orderView({ ...sale, items: [line] });
  assert.equal(projected.items[0].quantity, line.seats.length);
  assert.deepEqual(projected.items[0].seats, line.seats);
  for (const [field, amount] of Object.entries(totals)) assert.equal(projected[field], amount);
  assert.throws(() => orderView({ ...sale, items: [{ ...line, quantity: 1 }] }), { status: 502 });
});
