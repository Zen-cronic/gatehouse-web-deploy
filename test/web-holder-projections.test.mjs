import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import test from 'node:test';
import { createHandler, origin } from '../server.mjs';
import { AUTH, SessionStore } from '../server-session.mjs';

const buyer = { id: 'buyer', email: 'buyer@example.invalid' };
const recipient = { id: 'recipient', email: 'recipient@example.invalid' };
const order = {
  id: 'booking', event_id: 'show', user_id: buyer.id, status: 'paid', total_cents: 200,
  items: [{ ticket_type_id: 'tier', quantity: 2, price_cents: 100 }],
};
function admission(id, seat) {
  return {
    id, order_id: order.id, event_id: order.event_id, ticket_type_id: 'tier', status: 'valid',
    price_cents: 100, seat, transfer_count: 0, holder_email: buyer.email, code: 'entry-' + id,
  };
}

// Use ordinary named-session reads with the service and session store in memory.
function reader(t, user, rows, layout) {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const headers = { host: new URL(origin).host, 'x-gatehouse-browser': randomBytes(32).toString('hex') };
  sessions.issue({
    req: { headers }, getHeader() {}, setHeader(_, [cookie]) { headers.cookie = cookie.split(';')[0]; },
  }, AUTH, { user, token: user.id });
  const handler = createHandler({
    sessions,
    fetcher: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer ' + user.id);
      const path = new URL(url).pathname;
      if (path === '/api/me') return Response.json({ user });
      if (path === '/api/me/tickets')
        return Response.json({ items: rows.filter(ticket => ticket.holder_email.toLowerCase() === user.email) });
      if (path === '/api/me/orders')
        return Response.json({ items: user.id === order.user_id ? [{ ...order, tickets: rows }] : [] });
      if (path === '/api/orders/booking')
        return Response.json(layout === 'nested' ? { order: { ...order, tickets: rows } } : { order, tickets: rows });
      if (path === '/api/tickets/first' && rows[0].holder_email.toLowerCase() === user.email)
        return Response.json({ ticket: rows[0] });
      return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    },
  });
  return async (url, expectedStatus = 200) => {
    const chunks = [];
    const res = Object.assign(new Writable({
      write(chunk, _, done) { chunks.push(chunk); done(); },
    }), { statusCode: 200, setHeader() {} });
    await handler({ url, method: 'GET', headers }, res);
    assert.equal(res.statusCode, expectedStatus);
    return JSON.parse(Buffer.concat(chunks).toString());
  };
}

function walletRow(ticket) {
  const { id, order_id, event_id, ticket_type_id, seat, status, transfer_count, price_cents } = ticket;
  return { id, order_id, event_id, ticket_type_id, seat, status, transfer_count, price_cents };
}

for (const layout of ['nested', 'top-level']) {
  test(layout + ' order and wallet follow a transfer while detail reveals only the current code', async t => {
    const first = admission('first', 'A1'), sibling = admission('sibling', 'A2');
    const rows = [first, sibling];
    const readBuyer = reader(t, buyer, rows, layout);
    const readRecipient = reader(t, recipient, rows, layout);
    const wallet = '/local/wallet', receipt = '/local/orders/booking', detail = '/local/api/tickets/first';
    const before = await readBuyer(wallet);
    assert.deepEqual(before.tickets, rows.map(walletRow));
    assert.deepEqual(before.orders[0].tickets, before.tickets);
    assert.equal((await readBuyer(detail)).ticket.code, first.code);
    assert.deepEqual((await readBuyer(receipt)).tickets.map(t => t.is_holder), [true, true]);

    Object.assign(first, { holder_email: recipient.email.toUpperCase(), code: 'replacement', transfer_count: 1 });
    const after = await readBuyer(wallet);
    assert.deepEqual(after.tickets, [walletRow(sibling)]);
    assert.deepEqual(after.orders[0].tickets, rows.map(walletRow));
    assert.deepEqual(await readRecipient(wallet), { tickets: [walletRow(first)], orders: [] });
    await readBuyer(detail, 404);
    const current = (await readRecipient(detail)).ticket;
    assert.equal(current.holder_email, first.holder_email);
    assert.equal(current.code, first.code);

    const purchase = await readBuyer(receipt);
    assert.deepEqual(purchase.tickets, rows.map((ticket, index) => ({
      ...walletRow(ticket), holder_email: ticket.holder_email, is_holder: index === 1,
    })));
    assert.deepEqual(purchase.order.tickets, purchase.tickets);
    // A service-authorized non-buyer order read still uses the attendee projection.
    const other = await readRecipient(receipt);
    assert.deepEqual(other.tickets, [{ ...walletRow(first), holder_email: first.holder_email, is_holder: true }]);
    assert.ok(!Object.hasOwn(other.order, 'tickets'));
  });

  test(layout + ' pre-B receipt keeps only the current holder’s five status fields', async t => {
    const rows = [buyer, recipient].map(user => ({
      id: user.id, order_id: order.id, event_id: order.event_id, ticket_type_id: 'tier',
      status: 'checked_in', price_cents: 100, holder_email: user.email, code: 'entry-' + user.id,
    }));
    const read = reader(t, buyer, rows, layout);
    const data = await read('/local/orders/booking');
    assert.deepEqual(data.tickets, [{
      order_id: order.id, event_id: order.event_id, ticket_type_id: 'tier', status: 'checked_in', price_cents: 100,
    }]);
    assert.ok(!Object.hasOwn(data.order, 'tickets'));
    const wallet = await read('/local/wallet');
    const summaries = rows.map(({ holder_email, code, ...summary }) => summary);
    assert.deepEqual(wallet.tickets, summaries.slice(0, 1));
    assert.deepEqual(wallet.orders[0].tickets, summaries);
  });
}
