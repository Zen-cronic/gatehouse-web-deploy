import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { surface } from './fixtures/browser-surface.mjs';

test('sign-in finishing after navigation replaces the visible wallet and its revealed codes', async t => {
  const loginStarted = Promise.withResolvers(), finishLogin = Promise.withResolvers();
  const oldMetadata = Promise.withResolvers(), newWallet = Promise.withResolvers();
  const walletReads = [];
  let buyer = 'alex';
  const ui = surface(t, '/login', async (path, opts) => {
    if (path === '/local/api/auth/login') {
      loginStarted.resolve();
      await finishLogin.promise;
      buyer = 'sam';
      return { data: { user: { id: buyer } } };
    }
    if (path === '/local/session') return { data: { kind: 'named', guest: buyer } };
    const actor = opts.headers.get('x-gatehouse-expect-actor');
    if (path === '/local/wallet') {
      walletReads.push(actor);
      if (actor === 'sam') await newWallet.promise;
      return { data: { orders: [], tickets: [{
        id: actor + '-ticket', event_id: actor, order_id: 'hold', ticket_type_id: 'floor',
        status: 'valid', transfer_count: 0,
      }] } };
    }
    if (path === '/local/api/me/tickets') {
      assert.equal(actor, 'alex');
      return { data: { items: [{ event_id: actor, order_id: 'hold', ticket_type_id: 'floor',
        status: 'valid', code: 'alex-entry' }] } };
    }
    if (path === '/local/events/alex') await oldMetadata.promise;
    else assert.equal(path, '/local/events/sam');
    return { data: { event: { id: path.split('/').pop(), title: 'Fair' }, tickets: [] } };
  });
  ui.local.setItem('gatehouse.account', 'signed-in');
  await import('../public/app.js');
  await import('../public/workspace.js');
  await nextTurn();
  assert.match(ui.main.html, /data-work-form="account-login"/);
  t.mock.method(globalThis, 'FormData', function () {
    return [['email', 'sam@example.test'], ['password', 'test-password']];
  });
  const form = { dataset: { workForm: 'account-login' }, querySelectorAll: () => [] };
  const signIn = () => ui.docEvents.submit({ target: { closest: () => form }, preventDefault() {} });
  const submitted = signIn();
  await loginStarted.promise;
  ui.address.hash = '/tickets';
  ui.events.hashchange();
  await nextTurn();
  assert.match(ui.main.html, /href="#\/ticket\/alex-ticket"/);
  const codes = ui.main.walletCodes;
  await ui.clickButton({
    dataset: { groupEvent: 'alex', groupType: 'floor', groupOrder: 'hold' },
    hasAttribute: key => key === 'data-show-codes', getAttribute: () => 'false', setAttribute() {},
    nextElementSibling: codes, get isConnected() { return codes === ui.main.walletCodes; },
  });
  assert.match(ui.main.walletCodes.innerHTML, /alex-entry/);

  finishLogin.resolve();
  await submitted;
  // The production form skips its destination and render event after the buyer leaves it.
  assert.equal(ui.address.hash, '#/tickets');
  assert.doesNotMatch(ui.main.html, /alex-ticket/);
  assert.equal(ui.main.walletCodes, null);
  assert.match(ui.main.html, /Loading/);
  newWallet.resolve();
  await nextTurn();
  assert.match(ui.main.html, /href="#\/ticket\/sam-ticket"/);
  oldMetadata.resolve();
  await nextTurn();
  assert.match(ui.main.html, /href="#\/ticket\/sam-ticket"/);
  assert.doesNotMatch(ui.main.html, /alex-ticket/);
  assert.equal(ui.main.walletCodes.innerHTML, '');
  assert.deepEqual(walletReads, ['alex', 'sam']);

  // Staying on the form still takes the buyer to the account page.
  ui.address.hash = '/login';
  ui.events.hashchange();
  await nextTurn();
  await signIn();
  assert.equal(ui.address.hash, '#/account');
});

test('a wallet response from before the account change cannot replace the current wallet', async t => {
  const previousWallet = Promise.withResolvers();
  const reads = [];
  let buyer = 'alex';
  const ui = surface(t, '/tickets', async (path, opts) => {
    if (path === '/local/session') return { data: { guest: buyer, kind: 'named' } };
    if (path === '/local/events/fair') return { data: { event: { id: 'fair' }, tickets: [] } };
    assert.equal(path, '/local/wallet');
    const actor = opts.headers.get('x-gatehouse-expect-actor');
    reads.push(actor);
    if (actor === 'alex') await previousWallet.promise;
    return { data: { orders: [{ id: actor + '-hold', event_id: 'fair', status: 'pending' }], tickets: [] } };
  });
  await import('../public/app.js?fixture=pending-wallet');
  await nextTurn();
  assert.deepEqual(reads, ['alex']);
  buyer = 'sam';
  ui.local.setItem('gatehouse.account-change', 'second-login');
  ui.events['gatehouse-account']();
  await nextTurn();
  assert.match(ui.main.html, /href="#\/order\/sam-hold"/);
  previousWallet.resolve();
  await nextTurn();
  assert.doesNotMatch(ui.main.html, /alex-hold/);
  assert.match(ui.main.html, /href="#\/order\/sam-hold"/);
  assert.deepEqual(reads, ['alex', 'sam']);
});

test('the host preview announces the account switch as soon as the preview is ready', async t => {
  let switched = false;
  const ui = surface(t, '/host', async (path, opts) => {
    if (path === '/local/account') {
      if (switched) return { status: 503, data: { error: 'unavailable' } };
      return { data: { user: { id: 'alex' } } };
    }
    if (path === '/local/api/orgs') return { data: { items: [] } };
    assert.equal(path, '/local/demo-workspace');
    assert.equal(opts.headers.get('x-gatehouse-expect-user'), 'alex');
    switched = true;
    return { data: { org_id: 'studio', role: 'staff' } };
  });
  const { workspacePage } = await import('../public/workspace.js?fixture=demo-account-change');
  assert.match(await workspacePage('/host'), /data-work-form="host-demo"/);
  const signals = [];
  ui.events['gatehouse-account'] = () => signals.push(ui.local.getItem('gatehouse.account-change'));
  t.mock.method(globalThis, 'FormData', function () { return [['role', 'staff']]; });
  const form = { dataset: { workForm: 'host-demo' }, querySelectorAll: () => [] };
  await ui.docEvents.submit({ target: { closest: () => form }, preventDefault() {} });
  assert.equal(signals.length, 1);
  assert.ok(signals[0]);
  assert.equal(ui.local.getItem('gatehouse.account'), 'signed-in');
  assert.equal(ui.address.hash, '#/host/studio');
});
