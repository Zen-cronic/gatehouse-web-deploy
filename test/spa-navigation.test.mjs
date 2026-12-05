import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { surface } from './fixtures/browser-surface.mjs';

test('pending navigation retains an inert view and a superseded response never replaces the destination', async t => {
  const slow = Promise.withResolvers();
  const ui = surface(t, '/event/original', async path => {
    const id = path.split('/').pop();
    if (id === 'slow') await slow.promise;
    return { data: { event: { id, title: id, status: 'published' }, tickets: [] } };
  });
  await import('../public/app.js?fixture=stable-route');
  await nextTurn();
  const visible = ui.main.html;
  assert.match(visible, /<h1>original<\/h1>/);
  ui.address.hash = '/event/slow';
  ui.events.hashchange();
  assert.equal(ui.main.html, visible);
  assert.equal(ui.main.inert, true);
  ui.address.hash = '/event/latest';
  ui.events.hashchange();
  await nextTurn();
  assert.equal(ui.main.inert, false);
  assert.match(ui.main.html, /<h1>latest<\/h1>/);
  slow.resolve();
  await nextTurn();
  assert.match(ui.main.html, /<h1>latest<\/h1>/);
});

test('internal query links keep the app alive and modified or external clicks retain browser handling', async t => {
  const ui = surface(t, '/event/a', async path => ({
    data: path === '/local/events' ? { events: [] } : { event: { id: 'a', title: 'A' }, tickets: [] },
  }));
  await import('../public/app.js?fixture=spa-links');
  await nextTurn();
  const writes = [];
  const old = Object.getOwnPropertyDescriptor(globalThis, 'history');
  Object.defineProperty(globalThis, 'history', { configurable: true, value: {
    replaceState() {},
    pushState(state, title, url) { writes.push(url.href); ui.address.href = url.href; },
  } });
  t.after(() => old ? Object.defineProperty(globalThis, 'history', old) : delete globalThis.history);
  function click(href, options = {}) {
    let prevented = false;
    const link = { href: new URL(href, ui.address).href, getAttribute: () => href, hasAttribute: () => false };
    ui.docEvents.click({ button: 0, target: { closest: () => link },
      preventDefault() { prevented = true; }, ...options });
    return prevented;
  }
  assert.equal(click('https://example.org/'), false);
  assert.equal(click('/?look=calendar#/', { metaKey: true }), false);
  assert.equal(click('/?look=calendar#/', { button: 1 }), false);
  assert.equal(click('#content'), false);
  assert.equal(click('/?look=calendar#/'), true);
  await nextTurn();
  assert.deepEqual(writes, ['http://127.0.0.1:18480/?look=calendar#/']);
  assert.equal(document.body.dataset.look, 'calendar');
  assert.match(ui.main.html, /Discover events/);
});

test('leaving a wallet clears its contents before a pending entry-code response finishes', async t => {
  const codes = Promise.withResolvers(), destination = Promise.withResolvers();
  const ui = surface(t, '/tickets', async path => {
    if (path === '/local/session') return { data: { kind: 'named', guest: 'alex' } };
    const ticket = { id: 'old-ticket', event_id: 'old', ticket_type_id: 'floor', status: 'valid', order_id: 'hold' };
    if (path === '/local/wallet') return { data: { orders: [], tickets: [ticket] } };
    if (path === '/local/api/me/tickets') {
      await codes.promise;
      return { data: { items: [{ ...ticket, code: 'old-entry-code' }] } };
    }
    if (path === '/local/events/new') await destination.promise;
    return { data: { event: { id: path.split('/').pop(), title: 'Event', status: 'published' }, tickets: [] } };
  });
  await import('../public/app.js?fixture=private-route');
  await nextTurn();
  const panel = ui.main.walletCodes;
  assert.ok(panel);
  const action = ui.clickButton({ dataset: { groupEvent: 'old', groupType: 'floor', groupOrder: 'hold' },
    hasAttribute: key => key === 'data-show-codes', getAttribute: () => 'false', setAttribute() {},
    nextElementSibling: panel, isConnected: true });
  ui.address.hash = '/event/new';
  ui.events.hashchange();
  assert.equal(ui.main.walletCodes, null);
  assert.doesNotMatch(ui.main.html, /old-ticket/);
  codes.resolve();
  await action;
  assert.equal(panel.innerHTML, '');
  destination.resolve();
  await nextTurn();
});
