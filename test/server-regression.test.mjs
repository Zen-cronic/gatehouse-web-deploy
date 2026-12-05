import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { confirmationLimit, createBooking, guestTag, orderView, reservationLimit } from '../bridge.mjs';
import { checkOrderWrite, readAction, transport } from '../local-api.mjs';
import { AUTH, DEMO, VISITOR, SessionStore } from '../server-session.mjs';
import { createHandler, origin } from '../server.mjs';

const proof = () => randomBytes(32).toString('hex');
const host = new URL(origin).host;
function input(bytes, headers = {}) {
  return Object.assign(Readable.from(bytes ? [Buffer.from(bytes)] : []), { headers });
}

test('action decoder accepts empty UI actions and validates JSON, framing and limits in isolation', async () => {
  const json = { 'content-type': 'application/json; charset=utf-8' };
  assert.deepEqual(await readAction(input('', { 'content-length': '0' }), 8, []), {});
  assert.deepEqual(await readAction(input('{}', json), 8, []), {});
  for (const [body, headers, status] of [
    ['{', json, 400], ['null', json, 400], ['[]', json, 400], ['{"x":1}', json, 400],
    ['{}', {}, 400], ['', { 'content-length': '2' }, 400],
    ['{}', { ...json, 'content-length': '2', 'transfer-encoding': 'chunked' }, 400],
    ['{}', { ...json, 'content-length': '2x' }, 400],
    ['{}', { ...json, 'content-length': '1' }, 400],
    ['{}       ', json, 413],
  ]) {
    await assert.rejects(readAction(input(body, headers), 8, []), e => e.status === status);
  }
});

test('order line aliases preserve the recorded unit price including free tickets', () => {
  for (const fields of [{ unit_price_cents: 0, price_cents: 42 }, { price_cents: 0 }, { unit_price_cents: 42 }]) {
    const expected = fields.unit_price_cents ?? fields.price_cents;
    const item = { ticket_type_id: 'tier', quantity: 2, ...fields };
    const result = orderView({ id: 'order', event_id: 'event', status: 'paid', total_cents: 2 * expected, items: [item] });
    assert.equal(result.items[0].price_cents, expected);
    assert.equal(result.items[0].unit_price_cents, expected);
  }
});

test('null booking input is rejected before deriving a tag or calling upstream', async () => {
  await assert.rejects(createBooking('show', undefined, null, assert.fail),
    { status: 400, code: 'validation_error' });
});

function browser(handler, browserKey, jar = new Map()) {
  return async (method, url, body, overrides) => {
    const headers = { host, origin, cookie: [...jar].map(([k, v]) => k + '=' + v).join('; ') };
    if (browserKey) headers['x-gatehouse-browser'] = browserKey;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const bytes = Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const req = Object.assign(input(bytes, { ...headers, ...overrides }), { method, url });
    const fields = new Map();
    const chunks = [];
    const res = Object.assign(new Writable({
      write(chunk, _, done) { chunks.push(Buffer.from(chunk)); done(); },
    }), {
      statusCode: 200,
      getHeader: k => fields.get(k),
      setHeader: (k, v) => fields.set(k, v),
    });
    await handler(req, res);
    for (const line of fields.get('Set-Cookie') || []) {
      const [name, value] = line.split(';')[0].split('=');
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return { status: res.statusCode, fields, data: JSON.parse(Buffer.concat(chunks).toString() || 'null') };
  };
}

test('returning guest renews the same wallet after API expiry and retains it across named sign-in and sign-out', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  let guestLogin, guestToken, namedToken;
  let registrations = 0, renewals = 0;
  const wallet = { id: 'one-ticket', status: 'valid', order_id: 'booking', event_id: 'show', ticket_type_id: 'floor' };
  const service = async (url, options) => {
    const { pathname, origin: target } = new URL(url);
    assert.equal(target, 'http://127.0.0.1:18481');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['x-gatehouse-browser'], undefined);
    const body = options.body && JSON.parse(options.body);
    if (pathname === '/api/auth/register') {
      registrations++;
      guestLogin = { email: body.email, password: body.password };
      guestToken = randomUUID();
      return Response.json({ user: { id: 'guest' }, token: guestToken }, { status: 201 });
    }
    if (pathname === '/api/auth/login') {
      if (body.email === 'named@example.invalid') {
        namedToken = randomUUID();
        return Response.json({ user: { id: 'named' }, token: namedToken });
      }
      assert.ok(body.email === guestLogin.email && body.password === guestLogin.password);
      renewals++;
      guestToken = randomUUID();
      return Response.json({ user: { id: 'guest' }, token: guestToken });
    }
    const named = namedToken && options.headers.Authorization === 'Bearer ' + namedToken;
    if (!named && (!guestToken || options.headers.Authorization !== 'Bearer ' + guestToken))
      return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });
    if (pathname === '/api/me') return Response.json({ user: { id: named ? 'named' : 'guest' } });
    if (pathname === '/api/auth/logout') return new Response(null, { status: 204 });
    assert.ok(['/api/me/tickets', '/api/me/orders'].includes(pathname));
    const items = !named && pathname.endsWith('/tickets') ? [wallet] : [];
    return Response.json({ items, next_cursor: null });
  };
  const key = proof(), jar = new Map();
  const first = browser(createHandler({ sessions, fetcher: service }), key, jar);
  const [initial, secondTab] = await Promise.all([
    first('POST', '/local/session', {}), first('POST', '/local/session', {}),
  ]);
  assert.equal(initial.status, 200);
  assert.deepEqual(secondTab.data, initial.data);
  assert.equal(initial.data.kind, 'guest');
  assert.ok(!JSON.stringify([...initial.fields]).includes(guestToken));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(400 * 86400_000);
  jar.clear();
  guestToken = undefined;
  const returned = browser(createHandler({ sessions, fetcher: service }), key, jar);
  const [resumed, walletRead] = await Promise.all([
    returned('POST', '/local/session', { expectExisting: true, expectKind: 'guest' }),
    returned('GET', '/local/wallet'),
  ]);
  assert.deepEqual(resumed.data, initial.data);
  assert.equal(walletRead.data.tickets[0].order_id, 'booking');
  assert.equal(renewals, 1);
  assert.equal(registrations, 1);
  await returned('POST', '/local/api/auth/login', { email: 'named@example.invalid', password: proof() });
  assert.equal((await returned('GET', '/local/account')).data.user.id, 'named');
  assert.deepEqual((await returned('GET', '/local/wallet')).data.tickets, []);
  await returned('POST', '/local/api/auth/logout');
  assert.deepEqual((await returned('POST', '/local/session', { expectKind: 'guest' })).data, initial.data);
  await returned('POST', '/local/api/auth/logout');
  assert.equal((await returned('GET', '/local/wallet')).status, 401);
  assert.deepEqual((await returned('POST', '/local/session', {})).data, initial.data);
  assert.equal((await returned('GET', '/local/wallet')).data.tickets[0].order_id, 'booking');
  assert.equal(registrations, 1);
});

test('a named session lookup requires its matching per-origin proof and cookie', t => {
  const store = new SessionStore(':memory:');
  t.after(() => store.close());
  const req = { headers: { host, 'x-gatehouse-browser': proof() } };
  let pair;
  store.issue({
    req, getHeader() {}, setHeader(_, lines) { pair = lines[0].split(';')[0]; },
  }, AUTH, { token: randomUUID() });
  req.headers.cookie = pair;
  assert.ok(store.get(req, AUTH));
  const other = { headers: { ...req.headers, 'x-gatehouse-browser': proof() } };
  assert.equal(store.get(other, AUTH), undefined);
  assert.equal(store.get(req, DEMO), undefined);
});

test('an older proof-bound guest keeps its original tag across renewal and sign-out', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  for (const signOutFirst of [false, true]) {
    const key = proof();
    const token = randomUUID();
    const login = { email: randomUUID() + '@example.invalid', password: proof() };
    sessions.issue({ req: { headers: { host, 'x-gatehouse-browser': key } } }, VISITOR, { token, login });
    const handler = createHandler({ sessions, fetcher: async (url, opts) => {
      const path = new URL(url).pathname;
      if (path === '/api/auth/login') {
        assert.deepEqual(JSON.parse(opts.body), login);
        return Response.json({ token: randomUUID(), user: { id: login.email } });
      }
      assert.equal(opts.headers.Authorization, 'Bearer ' + token);
      assert.equal(path, signOutFirst ? '/api/auth/logout' : '/api/me');
      return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });
    } });
    const request = browser(handler, key);
    if (signOutFirst) assert.equal((await request('POST', '/local/api/auth/logout')).status, 204);
    const reply = await request('POST', '/local/session', { expectKind: 'guest', expectExisting: true });
    assert.deepEqual([reply.status, reply.data], [200, { kind: 'guest', guest: guestTag(token) }]);
  }
});

test('public discovery projects covers and ticket types without a proof or upstream bearer', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const handler = createHandler({ sessions, fetcher: async (url, options) => {
    assert.deepEqual(options.headers, {});
    const event = { id: 'event', org_id: 'venue', cover_url: '/cover', private_notes: 'internal' };
    const pathname = new URL(url).pathname;
    if (pathname === '/api/events/event')
      return Response.json({ event, ticket_types: [{ id: 'tier', remaining: 4, internal_cost: 100 }] });
    return Response.json({ items: [event], next_cursor: null });
  } });
  const read = browser(handler, undefined, new Map([['gatehouse_guest', '%']]));
  const result = await read('GET', '/local/events');
  assert.deepEqual(result.data.events, [{ id: 'event', org_id: 'venue', cover_url: '/cover' }]);
  assert.match(result.fields.get('Set-Cookie')[0], /Max-Age=0/);
  const detail = await read('GET', '/local/events/event');
  assert.deepEqual(detail.data, { event: result.data.events[0], tickets: [{ id: 'tier', remaining: 4 }] });
});

test('transport treats a redirect response as unavailable before projecting any response', async () => {
  let reads = 0;
  const send = transport(async (_, options) => {
    assert.equal(options.redirect, 'error');
    reads++;
    return new Response(null, { status: 307 });
  });
  await assert.rejects(send('GET', '/health'), e => e.status === 502);
  assert.equal(reads, 1);
});

test('order authorization reads verify identity and resource visibility before reporting input errors', async () => {
  const token = randomUUID();
  const paths = [];
  const read = async (path, options) => {
    paths.push(path);
    assert.equal(options?.method, undefined);
    if (path === '/me') return { user: { id: 'holder' } };
    if (path === '/orders/owned') return { order: { user_id: 'holder' } };
    if (path === '/orders/visible') return { order: { user_id: 'other' } };
    throw Object.assign(new Error('not_found'), { status: 404 });
  };
  await assert.rejects(checkOrderWrite(read, undefined, '/orders/owned/pay'), e => e.status === 401);
  assert.deepEqual(paths, []);
  await assert.rejects(checkOrderWrite(read, token, '/events/closed/orders'), e => e.status === 404);
  assert.deepEqual(paths.splice(0), ['/me', '/events/closed']);
  await assert.rejects(checkOrderWrite(read, token, '/orders/visible/cancel'), e => e.status === 403);
  assert.deepEqual(paths.splice(0), ['/me', '/orders/visible']);
  await checkOrderWrite(read, token, '/orders/owned/pay');
  assert.deepEqual(paths, ['/me', '/orders/owned']);
});

test('the attendee action adapter accepts the UI confirmation and a bodyless cancellation', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const token = randomUUID();
  const writes = [];
  const handler = createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/login') return Response.json({ token, user: { id: 'buyer' } });
    assert.ok(opts.headers.Authorization === 'Bearer ' + token);
    if (path === '/api/me') return Response.json({ user: { id: 'buyer' } });
    writes.push([path, opts.body && Object.keys(JSON.parse(opts.body))]);
    return Response.json({ order: {
      id: 'reservation', event_id: 'show', status: path.endsWith('/pay') ? 'paid' : 'cancelled',
      total_cents: 100, items: [{ ticket_type_id: 'regular', quantity: 1, price_cents: 100 }],
    } });
  } });
  const request = browser(handler, proof());
  await request('POST', '/local/api/auth/login', { email: 'holder@example.invalid', password: proof() });
  const expected = { 'x-gatehouse-expect-kind': 'named' };
  assert.equal((await request('POST', '/local/orders/first/pay', {}, expected)).status, 200);
  assert.equal((await request('POST', '/local/orders/second/cancel', undefined, expected)).status, 200);
  assert.deepEqual(writes, [['/api/orders/first/pay', ['card_number']], ['/api/orders/second/cancel', undefined]]);
});

test('the frontend request helper opens and resumes a guest session through the real adapter contract', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const token = randomUUID();
  const handler = createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/register') return Response.json({ token, user: { id: 'holder' } });
    assert.equal(path, '/api/me');
    assert.ok(opts.headers.Authorization === 'Bearer ' + token);
    return Response.json({ user: { id: 'holder' } });
  } });

  const values = new Map();
  const storage = {
    get length() { return values.size; },
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  for (const [name, value] of Object.entries({ localStorage: storage, sessionStorage: storage, location: { origin } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  const jar = new Map();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.redirect, 'error');
    const key = options.headers.get('x-gatehouse-browser');
    assert.match(key, /^[0-9a-f]{64}$/);
    const reply = await browser(handler, key, jar)(
      options.method ?? 'GET', url.pathname, options.body && JSON.parse(options.body), Object.fromEntries(options.headers),
    );
    return Response.json(reply.data, { status: reply.status });
  });
  const { localFetch } = await import('../public/browser-request.js');
  const start = options => localFetch('/local/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
  });
  const first = await start({});
  assert.equal(first.status, 200);
  const resumed = await start({ expectExisting: true, expectKind: 'guest' });
  assert.equal(resumed.status, 200);
  assert.deepEqual(await resumed.json(), await first.json());
  storage.setItem('gatehouse.account', 'signed-in');
  const wallet = await localFetch('/local/wallet');
  assert.equal(wallet.status, 401);
  assert.deepEqual(await wallet.json(), { error: 'unauthenticated' });
});

test('a valid booking checks the signed-in buyer and published event, then submits once', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const token = randomUUID();
  const calls = [];
  const item = { ticket_type_id: 'entry', quantity: 1 };
  const handler = createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    calls.push([opts.method, path]);
    switch (path) {
      case '/api/auth/login':
        return Response.json({ token, user: { id: 'buyer' } });
      case '/api/me':
        assert.ok(opts.headers.Authorization === 'Bearer ' + token);
        return Response.json({ user: { id: 'buyer' } });
      case '/api/events/show':
        assert.equal(opts.headers.Authorization, undefined);
        return Response.json({ event: { id: 'show' }, ticket_types: [] });
      case '/api/events/show/orders':
        assert.ok(opts.headers.Authorization === 'Bearer ' + token);
        assert.equal(opts.headers['Idempotency-Key'], 'attempt');
        assert.deepEqual(JSON.parse(opts.body), { items: [item] });
        return Response.json({ order: {
          id: 'reservation', event_id: 'show', status: 'paid', total_cents: 0,
          items: [{ ...item, unit_price_cents: 0 }],
        } }, { status: 201 });
      default:
        throw Error('Unexpected fixture route');
    }
  } });
  const request = browser(handler, proof());
  await request('POST', '/local/api/auth/login', { email: 'holder@example.invalid', password: proof() });
  const { data: { guest, kind } } = await request('POST', '/local/session', { expectKind: 'named' });
  assert.equal(kind, 'named');
  calls.length = 0;
  const reply = await request('POST', '/local/events/show/orders', { guest, key: 'attempt', items: [item] });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.order.items[0].price_cents, 0);
  assert.deepEqual(calls, [
    ['GET', '/api/me'], ['GET', '/api/events/show'], ['POST', '/api/events/show/orders'],
  ]);
});

test('named expiry demands a named sign-in even with a recoverable guest wallet', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const accounts = new Map();
  const calls = [];
  const bearers = [];
  const handler = createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    calls.push(path);
    bearers.push(opts.headers.Authorization);
    if (path === '/api/auth/register' || path === '/api/auth/login') {
      const { email } = JSON.parse(opts.body);
      const user = { id: email, email, name: 'Buyer', private_field: 'internal' };
      const token = randomUUID();
      accounts.set('Bearer ' + token, user);
      return Response.json({ user, token });
    }
    const user = accounts.get(opts.headers.Authorization);
    if (!user) return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });
    assert.equal(path, '/api/me');
    return Response.json({ user });
  } });
  const jar = new Map();
  const request = browser(handler, proof(), jar);
  const start = (options = {}) => request('POST', '/local/session', options);
  const guest = (await start()).data;
  const email = 'buyer@example.invalid';
  const namedUser = { id: email, email, name: 'Buyer' };
  const expected = { 'x-gatehouse-expect-kind': 'named' };
  const login = () => request('POST', '/local/api/auth/login', { email, password: proof() }, expected);
  assert.deepEqual((await login()).data, { user: namedUser });
  assert.deepEqual((await request('GET', '/local/account')).data, { user: namedUser });
  const named = (await start({ expectKind: 'named' })).data;
  assert.equal(named.kind, 'named');
  assert.notEqual(named.guest, guest.guest);
  assert.equal((await start({ expectKind: 'guest' })).status, 409);
  assert.equal((await start({ expectKind: true })).status, 400);
  assert.equal((await request('POST', '/local/session', { expectKind: 'guest' }, expected)).status, 400);

  async function checkProtectedCalls() {
    const items = [{ ticket_type_id: 'tier', quantity: 1 }];
    for (const [method, path, body] of [
      ['GET', '/local/account'], ['GET', '/local/wallet'], ['GET', '/local/orders/booking'],
      ['GET', '/local/api/me/tickets'], ['GET', '/local/api/me/orders'], ['GET', '/local/api/orders/booking'],
      ['POST', '/local/events/show/orders', { guest: named.guest, key: 'booking', items }],
      ['POST', '/local/orders/booking/pay', {}], ['POST', '/local/orders/booking/cancel', {}],
      ['POST', '/local/api/events/show/orders', { items }],
      ['POST', '/local/api/orders/booking/pay', { card_number: '4242'.repeat(4) }],
      ['POST', '/local/api/orders/booking/cancel', {}],
      ['POST', '/local/session', { restart: true }],
    ]) {
      const reply = await request(method, path, body, { ...expected, 'idempotency-key': 'booking' });
      assert.equal(reply.status, 401, method + ' ' + path);
      assert.equal(reply.data.error.code ?? reply.data.error, 'unauthenticated');
    }
  }

  // The bearer can expire while the local cookie still resolves to its record.
  const namedToken = [...accounts].find(([, user]) => user.email === email)[0];
  accounts.delete(namedToken);
  bearers.length = 0;
  await checkProtectedCalls();
  assert.deepEqual([...new Set(bearers)], [namedToken]);
  const expired = await start({ expectKind: 'named', expectExisting: true, restart: true });
  assert.deepEqual([expired.status, expired.data], [401, { error: 'unauthenticated' }]);
  assert.equal((await request('GET', '/local/account')).status, 401);
  assert.equal((await request('POST', '/local/api/auth/logout')).status, 204);
  assert.deepEqual((await start({ expectKind: 'guest' })).data, guest);

  await login();
  assert.deepEqual((await start({ expectKind: 'named' })).data, named);
  t.mock.timers.tick(86400_001);
  // A missing named cookie and an expired local record both fail before guest renewal.
  calls.length = 0;
  await checkProtectedCalls();
  for (const restart of [false, true])
    assert.equal((await start({ expectKind: 'named', expectExisting: true, restart })).status, 401);
  jar.delete(AUTH);
  await checkProtectedCalls();
  assert.equal((await start({ expectKind: 'named' })).status, 401);
  assert.deepEqual(calls, []);
  assert.deepEqual((await request('GET', '/local/account')).data, { user: null });
  assert.deepEqual((await login()).data, { user: namedUser });
  assert.deepEqual((await request('POST', '/local/session', {}, expected)).data, named);
});

test('ticket reveal follows the active holder while receipts only project their own ticket statuses', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const first = { id: 'first', email: 'first@example.invalid' };
  const second = { id: 'second', email: 'second@example.invalid' };
  const tickets = [
    { id: 'a', holder_email: first.email, status: 'valid', code: 'fixture-first' },
    { id: 'b', holder_email: first.email, status: 'checked_in', code: 'fixture-checked' },
    { id: 'c', holder_email: second.email, status: 'void', code: 'fixture-second' },
  ].map(ticket => ({ ...ticket, price_cents: 100, event_id: 'show', order_id: 'booking', ticket_type_id: 'tier' }));
  const order = { id: 'booking', event_id: 'show', user_id: 'first', status: 'paid', total_cents: 300,
    items: [{ ticket_type_id: 'tier', quantity: 3, unit_price_cents: 100 }] };
  const bearer = new Map();
  const handler = createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/login') {
      const { email } = JSON.parse(opts.body);
      const user = email === first.email ? first : second;
      const token = randomUUID();
      bearer.set('Bearer ' + token, user);
      return Response.json({ user, token });
    }
    const user = bearer.get(opts.headers.Authorization);
    assert.ok(user);
    if (path === '/api/me') return Response.json({ user });
    if (path === '/api/auth/logout') return new Response(null, { status: 204 });
    if (path === '/api/orders/booking') return Response.json({ order, tickets });
    if (path === '/api/me/tickets')
      return Response.json({ items: tickets.filter(ticket => ticket.holder_email === user.email) });
    if (path === '/api/me/orders') return Response.json({ items: user === first ? [order] : [] });
    throw Error('Unexpected fixture route');
  } });
  const key = proof(), jar = new Map();
  const request = browser(handler, key, jar);
  const secondTab = browser(handler, key, jar);
  await request('POST', '/local/api/auth/login', { email: first.email, password: proof() });
  const original = (await request('POST', '/local/session', { expectKind: 'named' })).data;
  const ticketPath = '/local/api/me/tickets?limit=100';
  const receiptPath = '/local/orders/booking';
  const expected = { 'x-gatehouse-expect-kind': 'named' };
  const firstReceipt = await request('GET', receiptPath, undefined, expected);
  assert.equal(firstReceipt.data.order.total_cents, 300);
  assert.equal(firstReceipt.data.order.can_manage, true);
  assert.deepEqual(firstReceipt.data.tickets.map(ticket => ticket.status), ['valid', 'checked_in']);
  assert.deepEqual(Object.keys(firstReceipt.data.tickets[0]).sort(),
    ['event_id', 'order_id', 'price_cents', 'status', 'ticket_type_id']);
  assert.deepEqual((await secondTab('GET', ticketPath)).data.items.map(ticket => ticket.id), ['a', 'b']);
  const otherBrowser = browser(handler, proof(), jar);
  assert.equal((await otherBrowser('GET', ticketPath)).status, 401);
  const replacedCookie = browser(handler, key, new Map(jar));

  await request('POST', '/local/api/auth/login', { email: second.email, password: proof() });
  const replacement = (await secondTab('POST', '/local/session', { expectKind: 'named' })).data;
  assert.notEqual(replacement.guest, original.guest);
  assert.equal((await replacedCookie('GET', ticketPath)).status, 401);
  assert.deepEqual((await secondTab('GET', ticketPath)).data.items.map(ticket => ticket.id), ['c']);
  assert.deepEqual((await secondTab('GET', '/local/wallet', undefined, expected)).data.orders, []);
  const hostReceipt = (await secondTab('GET', receiptPath)).data;
  assert.equal(hostReceipt.order.can_manage, false);
  assert.deepEqual(hostReceipt.tickets.map(ticket => ticket.status), ['void']);
  await request('POST', '/local/api/auth/logout');
  assert.equal((await secondTab('GET', ticketPath)).status, 401);
  assert.equal((await secondTab('GET', receiptPath)).status, 401);
});

test('reservations accept exactly 1 MiB and 20,000 lines while malformed bodies and large confirmations never dispatch', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const writes = [];
  const user = { id: 'buyer' };
  const token = randomUUID();
  const item = { ticket_type_id: 'tier', quantity: 1 };
  const order = { id: 'booking', user_id: user.id, event_id: 'show', status: 'pending', total_cents: 0, items: [item] };
  const handler = createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/login') return Response.json({ user, token });
    if (path === '/api/me') return Response.json({ user });
    if (path === '/api/events/show') return Response.json({ event: { id: 'show' }, ticket_types: [] });
    if (path === '/api/orders/booking' && opts.method === 'GET') return Response.json({ order });
    assert.ok(path === '/api/events/show/orders' || path === '/api/orders/booking/pay' || path === '/api/orders/booking/cancel');
    writes.push({ path, bytes: Buffer.byteLength(opts.body), body: JSON.parse(opts.body) });
    return Response.json({ order });
  } });
  const request = browser(handler, proof());
  await request('POST', '/local/api/auth/login', { email: 'buyer@example.invalid', password: proof() });
  const { data: { guest } } = await request('POST', '/local/session', { expectKind: 'named' });
  const attempt = { guest, key: 'limit-fixture' };
  const items = Array.from({ length: 20_000 }, () => item);
  const format = value => Buffer.from(JSON.stringify(value).padEnd(reservationLimit, ' '));
  const local = '/local/events/show/orders';
  const official = '/local/api/events/show/orders';
  const headers = { 'idempotency-key': 'limit-fixture' };
  assert.equal((await request('POST', local, format({ ...attempt, items }))).status, 200);
  assert.deepEqual(writes[0].body, { items });
  assert.equal((await request('POST', official, format({ items }), headers)).status, 200);
  assert.equal(writes[1].bytes, reservationLimit);
  assert.deepEqual(writes[1].body, { items });

  const oversized = Buffer.concat([format({ ...attempt, items }), Buffer.from(' ')]);
  assert.equal((await request('POST', local, oversized)).status, 413);
  assert.equal((await request('POST', official, oversized, headers)).status, 413);
  for (const bad of [[...items, item], [{ ...item, price_cents: 0 }], [{ ...item, quantity: 0 }], [null]]) {
    assert.equal((await request('POST', local, { ...attempt, items: bad })).status, 400);
    assert.equal((await request('POST', official, { items: bad }, headers)).status, 400);
  }
  const rounded = value => Buffer.from(JSON.stringify(value).replace('"quantity":1', '"quantity":1.00000000000000001'));
  assert.equal((await request('POST', local, rounded({ ...attempt, items: [item] }))).status, 400);
  assert.equal((await request('POST', official, rounded({ items: [item] }), headers)).status, 400);
  const padding = '{}'.padEnd(confirmationLimit + 1, ' ');
  for (const prefix of ['/local', '/local/api']) {
    for (const action of ['pay', 'cancel']) {
      const path = prefix + '/orders/booking/' + action;
      assert.equal((await request('POST', path, Buffer.from(padding))).status, 413);
      assert.equal((await request('POST', path, { unexpected: 'value' })).status, 400);
      assert.equal((await request('POST', path, Buffer.from('{'))).status, 400);
    }
  }
  assert.equal(writes.length, 2);
});

test('explicit restart replaces only an unrecoverable guest after successful registration', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  let token, reset = false, unavailable = false, registrations = 0;
  const request = browser(createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/register') {
      if (unavailable) return Response.json({ error: { code: 'unavailable' } }, { status: 503 });
      registrations++;
      reset = false;
      token = randomUUID();
      return Response.json({ token });
    }
    if (path === '/api/me' && !reset && opts.headers.Authorization === 'Bearer ' + token)
      return Response.json({ user: { id: 'visitor-' + registrations } });
    return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });
  } }), proof());
  const start = restart => request('POST', '/local/session', { expectKind: 'guest', restart });
  const first = await start(false);
  assert.deepEqual((await start(true)).data, first.data);
  reset = true;
  assert.equal((await start(false)).status, 401);
  unavailable = true;
  assert.equal((await start(true)).status, 503);
  assert.equal((await start(false)).status, 401);
  unavailable = false;
  const [a, b] = await Promise.all([start(true), start(true)]);
  assert.equal(a.status, 200);
  assert.deepEqual(a.data, b.data);
  assert.notEqual(first.data.guest, a.data.guest);
  assert.equal(registrations, 2);
});

test('rendered host and waitlist forms keep the original actor after a second-tab login', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  let writes = 0;
  const request = browser(createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/login') {
      const { email } = JSON.parse(opts.body);
      return Response.json({ token: email, user: { id: email } });
    }
    if (path === '/api/me') return Response.json({ user: { id: opts.headers.Authorization.slice(7) } });
    writes++;
    return Response.json({});
  } }), proof());
  const login = email => request('POST', '/local/api/auth/login', { email });
  await login('alex');
  const { data: actor } = await request('POST', '/local/session', { expectKind: 'named' });
  const hostHeaders = { 'x-gatehouse-expect-kind': 'named', 'x-gatehouse-expect-user': 'alex' };
  const queueHeaders = { 'x-gatehouse-expect-kind': 'named', 'x-gatehouse-expect-actor': actor.guest };
  await login('sam');
  for (const [path, headers] of [
    ['/local/api/orgs/studio/events', hostHeaders],
    ['/local/api/events/fair/ticket-types/general/waitlist', queueHeaders],
    ['/local/orders/booking/pay', queueHeaders],
  ]) assert.equal((await request('POST', path, {}, headers)).status, 409);
  assert.equal(writes, 0);
  await login('alex');
  assert.equal((await request('POST', '/local/api/events/fair/ticket-types/general/waitlist', {}, queueHeaders)).status, 200);
  assert.equal(writes, 1);
});

test('a repeated cursor ends discovery with a recoverable service error', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  let reads = 0;
  const request = browser(createHandler({ sessions, fetcher: async () => {
    assert.ok(++reads <= 2);
    return Response.json({ items: [], next_cursor: 'same' });
  } }));
  assert.deepEqual((await request('GET', '/local/events')).data, { error: 'unavailable' });
  assert.equal(reads, 2);
});

test('team updates reject a second overlapping writer and a late stale baseline', async () => {
  const { teamUpdates } = await import('../local-api.mjs');
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let name = 'Music', writes = 0;
  const update = teamUpdates(async (method, path, opts) => {
    if (path === '/orgs') return Response.json({ items: [{ id: 'studio', role: 'owner' }] });
    if (method === 'GET') return Response.json({ items: [{ id: 'music', name }] });
    writes++;
    started.resolve();
    await release.promise;
    name = JSON.parse(opts.body).name;
    return Response.json({});
  });
  const save = () => update('/orgs/studio/teams/music', { body: '{"name":"Live"}', token: 'owner' },
    encodeURIComponent(JSON.stringify({ name: 'Music' })));
  const first = save();
  await started.promise;
  await assert.rejects(save(), { code: 'team_edit_conflict' });
  release.resolve();
  await first;
  await assert.rejects(save(), { code: 'team_edit_conflict' });
  assert.equal(writes, 1);
});

test('an expired named bearer can still sign out from its own rendered account form', async t => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  let expired = false;
  const request = browser(createHandler({ sessions, fetcher: async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/login') return Response.json({ user: { id: 'alex' }, token: 'test-token' });
    if (!expired && path === '/api/me') return Response.json({ user: { id: 'alex' } });
    assert.equal(opts.headers.Authorization, 'Bearer test-token');
    return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });
  } }), proof());
  await request('POST', '/local/api/auth/login', { email: 'alex' });
  assert.equal((await request('GET', '/local/account')).data.user.id, 'alex');
  expired = true;
  const logout = user => request('POST', '/local/api/auth/logout', {}, {
    'x-gatehouse-expect-kind': 'named', 'x-gatehouse-expect-user': user,
  });
  assert.equal((await logout('sam')).status, 409);
  assert.equal((await logout('alex')).status, 204);
  assert.deepEqual((await request('GET', '/local/account')).data, { user: null });
});
