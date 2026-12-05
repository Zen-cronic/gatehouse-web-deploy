import assert from 'node:assert/strict';
import test from 'node:test';
import { buyerOrderPromo, buyerPromoField, promoAction, promoPage } from '../public/promo.js';
import { humanError } from '../public/workspace-ui.js';
import { readDraft, saveDraft } from '../public/booking.js';
import { createBooking, guestTag } from '../bridge.mjs';

const eventPath = 'orgs/print-room/events/sale';
const codesPath = eventPath + '/promo-codes';
const section = ['events', 'sale', 'promos'];
const event = { id: 'sale', title: 'Print sale' };
const ticketTypes = [{ id: 'floor', name: 'Floor' }, { id: 'late', name: 'Late entry' }];
const newCode = { event_id: 'sale', code: ' press-20 ', discount_type: 'percent', discount_value: '20', active: 'true' };

function fixture(t, role = 'owner') {
  t.mock.method(globalThis, 'FormData', function (fields) {
    return new URLSearchParams(Object.entries(fields).flatMap(([k, v]) =>
      (Array.isArray(v) ? v : [v]).map(item => [k, item])));
  });
  const calls = [];
  const codes = [];
  const ctx = {
    role, org: { id: 'print-room' }, base: '#/host/print-room',
    async list(path) {
      calls.push({ path });
      if (path === codesPath) return structuredClone(codes);
      throw Object.assign(new Error(), { status: 404, code: 'not_found' });
    },
    async api(path, options) {
      calls.push({ path, ...options });
      if (path === eventPath && !options) return { event, ticket_types: ticketTypes };
      if (path === codesPath && options.method === 'POST') {
        if (codes.some(p => p.code === options.body.code))
          throw Object.assign(new Error(), { status: 409, code: 'promo_code_taken' });
        const promo_code = { active: true, redemptions: 0, id: 'ink', ...options.body };
        codes.push(promo_code);
        return { promo_code };
      }
      if (path === codesPath + '/ink' && options.method === 'PATCH' && codes.length) {
        if (options.body.max_redemptions != null && options.body.max_redemptions < codes[0].redemptions)
          throw Object.assign(new Error(), { status: 409, code: 'max_redemptions_below_used' });
        return { promo_code: Object.assign(codes[0], options.body) };
      }
      throw Object.assign(new Error(), { status: 404, code: 'not_found' });
    },
  };
  return { ctx, calls, codes, submit: (action, fields) => promoAction(ctx, action, fields) };
}

for (const role of ['owner', 'staff']) {
  test(role + ' can create and list codes for a covered event', async t => {
    const { ctx, calls, submit } = fixture(t, role);
    const page = await promoPage(ctx, section);
    assert.match(page, /Print sale/);
    assert.match(page, /No promo codes/);
    const result = await submit('promo-create', { ...newCode, ticket_type_ids: ['floor', 'late'],
      starts_at: '2027-02-01T06:30', ends_at: '2027-03-01T06:30', max_redemptions: '10' });
    assert.ok(result.message);
    assert.deepEqual(calls.at(-1), { path: codesPath, method: 'POST', body: {
      code: 'PRESS-20', discount_type: 'percent', discount_value: 20, max_redemptions: 10,
      starts_at: '2027-02-01T06:30:00.000Z', ends_at: '2027-03-01T06:30:00.000Z',
      active: true, ticket_type_ids: ['floor', 'late'],
    } });
    const html = await promoPage(ctx, section);
    assert.match(html, /PRESS-20/);
    assert.match(html, /20%/);
    assert.match(html, /data-work-form="promo-edit"/);
    assert.match(html, /Late entry/);
  });
}

test('buyer and anonymous contexts cannot read or change organizer codes', async t => {
  const { ctx, calls, submit } = fixture(t);
  for (ctx.role of ['buyer', undefined]) {
    await assert.rejects(promoPage(ctx, section), { code: 'forbidden' });
    await assert.rejects(submit('promo-create', newCode), { code: 'forbidden' });
    await assert.rejects(submit('promo-edit', {}), { code: 'forbidden' });
  }
  assert.equal(calls.length, 0);
});

test('uncovered staff receive the scoped event denial on read and write', async t => {
  const { ctx, submit, codes } = fixture(t, 'staff');
  await assert.rejects(promoPage(ctx, ['events', 'other', 'promos']), { status: 404 });
  await assert.rejects(submit('promo-create', { ...newCode, event_id: 'other' }), { status: 404 });
  await assert.rejects(submit('promo-edit', { event_id: 'other', promo_id: 'ink', active: 'false',
    original_active: 'true' }), { status: 404 });
  assert.equal(codes.length, 0);
});

test('simultaneous case variants surface one success and one readable duplicate error from the fixture', async t => {
  const { submit, codes } = fixture(t);
  const results = await Promise.allSettled(['PrEsS-20', 'press-20'].map(code => submit('promo-create', { ...newCode, code })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const { reason } = results.find(r => r.status === 'rejected');
  assert.equal(reason.code, 'promo_code_taken');
  assert.match(humanError(reason), /already/i);
  assert.equal(codes.length, 1);
});

test('checkout binds one normalized code, omits a blank, and preserves the saved attempt', () => {
  assert.deepEqual(buyerOrderPromo(''), {});
  assert.deepEqual(buyerOrderPromo(' aBc-4 '), { promo_code: 'ABC-4' });
  for (const value of ['A', 'CODE SECOND', 'CODE,ANOTHER', ['CODE', 'NEXT']])
    assert.throws(() => buyerOrderPromo(value));
  const fresh = buyerPromoField({});
  assert.equal((fresh.match(/name="promo_code"/g) || []).length, 1);
  assert.doesNotMatch(fresh, /readonly|required/);
  assert.match(buyerPromoField({ key: 'reservation-1', promo_code: 'PRESS-20' }), /readonly/);
  assert.match(buyerPromoField({ key: 'reservation-1' }), /readonly/);
  assert.doesNotMatch(buyerPromoField({ promo_code: '"><b>' }), /<b>/);
});

test('reservation recovery forwards the exact key and optional code across two order lines', async () => {
  const entries = new Map();
  const storage = { setItem: (key, value) => entries.set(key, value), getItem: key => entries.get(key) };
  const items = [{ ticket_type_id: 'floor', quantity: 2 }, { ticket_type_id: 'late', quantity: 1 }];
  for (const entered of [' press-20 ', '']) {
    const calls = [];
    const attempt = { key: entered ? 'discount-attempt' : 'ordinary-attempt', guest: guestTag('buyer'),
      items, ...buyerOrderPromo(entered) };
    saveDraft(storage, event.id, attempt);
    const receive = async (path, options) => {
      calls.push({ path, key: options.key, body: options.body });
      return { order: { id: 'hold', event_id: event.id, items, total_cents: 1250, status: 'pending' } };
    };
    await createBooking(event.id, 'buyer', attempt, receive);
    await createBooking(event.id, 'buyer', readDraft(storage, event.id, attempt.guest), receive);
    const body = entered ? { items, promo_code: 'PRESS-20' } : { items };
    assert.deepEqual(calls, Array(2).fill({ path: '/events/sale/orders', key: attempt.key, body }));
  }
});

// Collect the actual controls used by the edit form, including its comparison values.
function editFields(html) {
  const body = html.match(/<form data-work-form="promo-edit"[^>]*>(.*?)<\/form>/s)?.[1];
  assert.ok(body, 'expected an edit form');
  const fields = Object.fromEntries(Array.from(body.matchAll(/<input [^>]*name="([^"]+)"[^>]* value="([^"]*)"/g), m => m.slice(1, 3)));
  fields.active = body.match(/<option value="(true|false)" selected>/)?.[1];
  return fields;
}

test('disjoint edits from the same rendered state send distinct PATCH bodies and preserve both changes', async t => {
  const { ctx, codes, calls, submit } = fixture(t);
  await submit('promo-create', { ...newCode, ends_at: '2027-03-01T06:30', max_redemptions: '10' });
  const fields = editFields(await promoPage(ctx, section));
  const ignored = { code: 'DIFFERENT', discount_type: 'amount', ticket_type_ids: ['late'], redemptions: '0' };
  const outcomes = await Promise.all([
    submit('promo-edit', { ...fields, ...ignored, active: 'false' }),
    submit('promo-edit', { ...fields, max_redemptions: '12', ends_at: '2027-03-01T06:30' }),
  ]);
  assert.equal(outcomes.length, 2);
  assert.deepEqual(calls.filter(c => c.method === 'PATCH').map(c => c.body), [{ active: false }, { max_redemptions: 12 }]);
  assert.deepEqual([codes[0].active, codes[0].max_redemptions, codes[0].code], [false, 12, 'PRESS-20']);
  const inactive = await promoPage(ctx, section);
  assert.match(inactive, /desk-status">Inactive/);
  await submit('promo-edit', { ...editFields(inactive), ends_at: '', max_redemptions: '', active: 'true' });
  assert.deepEqual(calls.at(-1).body, { ends_at: null, max_redemptions: null, active: true });
  const refreshed = await promoPage(ctx, section);
  assert.match(refreshed, /desk-status">Active/);
  const count = calls.length;
  await submit('promo-edit', editFields(refreshed));
  assert.equal(calls.length, count);
});

test('redemption limit conflict preserves usage and gives the host a recovery message', async t => {
  const { ctx, codes, submit } = fixture(t);
  await submit('promo-create', { ...newCode, max_redemptions: '5' });
  codes[0].redemptions = 3;
  const fields = editFields(await promoPage(ctx, section));
  await assert.rejects(submit('promo-edit', { ...fields, max_redemptions: '2' }),
    error => error.code === 'max_redemptions_below_used' && /limit|redemption/i.test(humanError(error)));
  assert.equal(codes[0].max_redemptions, 5);
  assert.match(await promoPage(ctx, section), /3 of 5 redeemed/);
});

test('creation validates discount units, code format, limits and UTC window before sending', async t => {
  const { submit, calls } = fixture(t);
  for (const changes of [
    { code: '' }, { code: 'INK_' }, { code: 'CODß' }, { code: 'P'.repeat(33) },
    { discount_type: 'other' }, { discount_value: '101' }, { discount_value: '0' },
    { discount_type: 'amount', discount_value: '1.5' }, { max_redemptions: '0' },
    { ends_at: '2027-02-31T12:00' }, { starts_at: '2027-02-01T13:00', ends_at: '2027-02-01T13:00' },
  ]) {
    await assert.rejects(submit('promo-create', { ...newCode, ...changes }), e => Boolean(e.publicMessage));
  }
  assert.equal(calls.length, 0);
  await submit('promo-create', { event_id: 'sale', code: 'LAST-OPENING', discount_type: 'amount', discount_value: '125' });
  assert.deepEqual(calls.at(-1).body, { code: 'LAST-OPENING', discount_type: 'amount', discount_value: 125 });
});

test('a new code is scoped to this event and type, and failed submissions do not alter other codes', async t => {
  const { ctx, codes, calls, submit } = fixture(t);
  const request = ctx.api.bind(ctx);
  ctx.api = (path, options) => {
    if (options?.body.ticket_type_ids?.some(id => !ticketTypes.some(type => type.id === id)))
      throw Object.assign(new Error(), { code: 'validation_error', status: 400 });
    return request(path, options);
  };
  await submit('promo-create', { ...newCode, active: 'false', ticket_type_ids: ['late'] });
  await assert.rejects(submit('promo-create', { ...newCode, code: 'PAPER', ticket_type_ids: ['outside'] }), { status: 400 });
  assert.equal(codes.length, 1);
  assert.equal(codes[0].active, false);
  assert.deepEqual(calls.at(-1).body.ticket_type_ids, ['late']);
  const html = await promoPage(ctx, section);
  assert.match(html, /20% off per ticket • Late entry/);
});
