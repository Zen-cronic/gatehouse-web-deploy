import assert from 'node:assert/strict';
import test from 'node:test';
import { hostPage } from '../public/host.js';
import {
  estimateOrder, feeField, feeLedger, priceBreakdown, readFee, readTax, taxField,
} from '../public/pricing.js';

const line = (ticket_type_id, quantity) => ({ ticket_type_id, quantity });
const totals = (subtotal_cents, discount_cents, fees_cents, tax_cents, total_cents) =>
  ({ subtotal_cents, discount_cents, fees_cents, tax_cents, total_cents });

function printed(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

test('fee and tax fields round-trip Canadian dollars and percentages as scalar integers', () => {
  for (const [render, read, prop, name, maximum] of [
    [feeField, readFee, 'fee_cents', 'fee', 100_000_000],
    [taxField, readTax, 'tax_rate_bps', 'tax_rate', 2500],
  ]) {
    for (const amount of [0, 1, 29, 1300, maximum]) {
      const html = render({ [prop]: amount });
      assert.match(html, /<label class="desk-field">/);
      assert.ok(html.includes(`name="${name}"`));
      assert.ok(html.includes(`max="${maximum / 100}"`));
      const value = html.match(/ value="([^"]+)"/)[1];
      assert.equal(read({ [name]: value }), amount);
      assert.equal(read({ elements: { namedItem: () => ({ value }) } }), amount);
      const data = new FormData();
      data.set(name, value);
      assert.equal(read(data), amount);
    }
    assert.equal(Number(render().match(/ value="([^"]+)"/)[1]), 0);
    for (const value of ['-0.01', '0.001', '1e1', 'Infinity', 'oops', '', String(maximum / 100 + 0.01)]) {
      assert.throws(() => read({ [name]: value }), e => Boolean(e.publicMessage));
    }
  }
});

test('estimates count seats and round half cents on each ticket including the service fee', () => {
  const types = [
    { id: 'floor', price_cents: 1, fee_cents: 3 },
    { id: 'balcony', price_cents: 2, fee_cents: 1 },
  ];
  assert.deepEqual(estimateOrder([line('floor', 3), { ticket_type_id: 'balcony', seats: ['L2', 'L3'] }],
    types, { tax_rate_bps: 1250 }), totals(7, 0, 11, 3, 21));
  assert.deepEqual(estimateOrder([line('free', 2)], [{ id: 'free', price_cents: 0 }], {}),
    totals(0, 0, 0, 0, 0));
  assert.deepEqual(estimateOrder([line('fee-only', 1)], [{ id: 'fee-only', price_cents: 0, fee_cents: 20 }],
    { tax_rate_bps: 2000 }), totals(0, 0, 20, 4, 24));
  assert.deepEqual(estimateOrder([], types, {}), totals(0, 0, 0, 0, 0));
  assert.throws(() => estimateOrder([line('gone', 1)], types, {}));
  assert.throws(() => estimateOrder([{ ...line('floor', 2), seats: ['L2'] }], types, {}));
});

test('the receipt uses stored order amounts through payment and later price changes', () => {
  const order = Object.freeze(totals(300, 20, 10, 29, 319));
  const before = printed(priceBreakdown({ ...order, status: 'pending' }));
  assert.match(before, /Subtotal \$3\.00.*Discount [−-]\$0\.20.*Service fees \$0\.10.*Tax \$0\.29.*Total \(CAD\) \$3\.19/);
  const current = estimateOrder([line('tier', 1)], [{ id: 'tier', price_cents: 1000 }], {});
  assert.equal(current.total_cents, 1000);
  assert.equal(printed(priceBreakdown({ ...order, status: 'paid' })), before);
  const legacy = printed(priceBreakdown({ total_cents: 215 }));
  assert.match(legacy, /Total \(CAD\) \$2\.15/);
  assert.doesNotMatch(legacy, /Subtotal|Tax|Discount|Service fees/);
  const incomplete = printed(priceBreakdown({ fees_cents: 20, total_cents: 215 }));
  assert.match(incomplete, /Service fees \$0\.20 Total \(CAD\) \$2\.15/);
  assert.doesNotMatch(incomplete, /Subtotal/);
});

test('a partial refund includes tax and retains the fee, and cancellation includes the remaining ticket fee', () => {
  const order = totals(300, 20, 10, 29, 319);
  const small = { status: 'void', price_paid_cents: 95, fee_cents: 5, tax_cents: 10, refunded_cents: 105 };
  const large = { status: 'valid', price_paid_cents: 185, fee_cents: 5, tax_cents: 19 };
  const receipt = tickets => printed(priceBreakdown({ ...order, tickets }));
  const partial = receipt([small, large]);
  assert.match(partial, /Refunded \$1\.05/);
  assert.match(partial, /service fee/i);
  assert.match(partial, /cancel/i);
  assert.match(receipt([small, { ...large, status: 'void', refunded_cents: 204 }]), /Refunded \$3\.09/);
  assert.match(receipt([small, { ...large, status: 'void', refunded_cents: 209 }]), /Refunded \$3\.14/);
  assert.match(receipt([{ ...small, refunded_cents: 0 }]), /Refunded \$0\.00/);
  assert.doesNotMatch(receipt([{ ...small, refunded_cents: undefined }]), /Refunded \$/);
});

test('independent drafts use their own rate and leave the shared catalog unchanged', async () => {
  const types = Object.freeze([Object.freeze({ id: 'floor', price_cents: 100, fee_cents: 4 })]);
  const quotes = await Promise.all([0, 1250, 2500].map(async tax_rate_bps =>
    estimateOrder([line('floor', 2)], types, { tax_rate_bps })));
  assert.deepEqual(quotes.map(q => q.total_cents), [208, 234, 260]);
});

test('ledger displays the retained fees and tax from the server summary through refunds', () => {
  for (const [fees_cents, tax_cents, fees, tax] of [[10, 29, '0.10', '0.29'], [10, 19, '0.10', '0.19'],
    [10, 0, '0.10', '0.00'], [5, 0, '0.05', '0.00']]) {
    const text = printed(feeLedger({ fees_cents, tax_cents }));
    assert.ok(text.includes('Service fees $' + fees));
    assert.ok(text.includes('Tax $' + tax));
  }
  assert.equal(feeLedger({ gross_cents: 120 }), '');
});

test('host ledger role gate allows owners and scoped leads and rejects ordinary staff and members before a read', async () => {
  for (const [role, can_view_ledger, allowed] of [
    ['owner', false, true], ['lead', false, true], ['staff', true, true],
    ['staff', false, false], ['member', false, false],
  ]) {
    const reads = [];
    const ctx = { role, org: { id: 'room', can_view_ledger }, base: '#/host/room',
      async api(path) {
        reads.push(path);
        return { items: [], summary: { gross_cents: 319, refunded_cents: 105, net_cents: 214,
          fees_cents: 10, tax_cents: 19 } };
      },
    };
    if (allowed) assert.match(printed(await hostPage(ctx, ['ledger'])), /Net sales \$2\.14/);
    else await assert.rejects(hostPage(ctx, ['ledger']), { code: 'forbidden' });
    assert.deepEqual(reads, allowed ? ['orgs/room/ledger?limit=30'] : []);
  }
});

test('a new organization can configure tax and transfer notifications before publishing an event', async () => {
  const {eventPage} = await import('../public/host-events.js');
  const ctx = { role:'owner', user:{id:'desk'}, org:{id:'office'}, base:'#/host/office',
    list: async () => [], api: async () => { throw Error('No catalog is available'); } };
  assert.match(await eventPage(ctx, ['events','new']), /name="tax_rate"/);
  assert.match(await hostPage(ctx, ['webhooks']), /value="ticket\.transferred"/);
});

test('host receipt uses the recorded refund and fees when the subtotal or ticket-level refund is missing', async () => {
  const order = {id:'receipt', event_id:'screen', status:'refunded', total_cents:110, refunded_cents:90, fees_cents:10};
  const ctx = {role:'owner', org:{id:'office'}, base:'#/host/office', api: async path =>
    path === 'orders/receipt'
      ? {order,tickets:[{id:'stub',status:'void',price_cents:100}]}
      : {event:{id:'screen',title:'Screening'},ticket_types:[]}};
  const html = printed(await hostPage(ctx, ['orders','receipt']));
  assert.match(html, /Refunded \$0\.90/);
  assert.doesNotMatch(html, /Refunded \$1\.00/);
  assert.match(html, /Service fees \$0\.10/);
  assert.doesNotMatch(html, /Subtotal/);
});

test('host refunds list the same eligible seats for nested and top-level receipts', async () => {
  const order = { id: 'receipt', event_id: 'screen', status: 'paid', total_cents: 110 };
  const tickets = [{ id: 'entry', status: 'valid', seat: 'B2', price_cents: 100 }];
  const render = detail => hostPage({
    role: 'owner', org: { id: 'office' }, base: '#/host/office',
    api: async path => path === 'orders/receipt' ? detail : { event: { title: 'Screening' } },
  }, ['orders', 'receipt']);
  const html = await render({ order, tickets });
  assert.match(html, /Seat B2/);
  assert.match(html, /data-work-form="host-refund"/);
  assert.equal(await render({ order: { ...order, tickets } }), html);
});
