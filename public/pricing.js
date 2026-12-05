import { field, money } from './workspace-ui.js';

const maxFee = 100_000_000;
const maxTax = 2_500;

function amountField(label, name, stored, max) {
  return field(label, name, {
    type: 'number', min: 0, max: max / 100, step: '0.01', required: true,
    value: ((stored ?? 0) / 100).toFixed(2),
  });
}

export function feeField(type) {
  return amountField('Service fee per ticket (CAD)', 'fee', type?.fee_cents, maxFee);
}

export function taxField(event) {
  return amountField('Tax rate (%)', 'tax_rate', event?.tax_rate_bps, maxTax);
}

// Accept the form itself, FormData, or the plain values used by the host edit form.
function readHundredths(form, name, max, message) {
  let raw;
  if (form?.elements?.namedItem) raw = form.elements.namedItem(name)?.value;
  else if (typeof form?.get === 'function') raw = form.get(name);
  else raw = form?.[name];
  const value = String(raw ?? '').trim();
  if (/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) {
    const [whole, fraction = ''] = value.split('.');
    const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (amount <= max) return amount;
  }
  throw Object.assign(new Error(message), { publicMessage: message });
}

export function readFee(form) {
  return readHundredths(form, 'fee', maxFee, 'Enter a service fee from $0 to $1,000,000 with up to two decimal places.');
}

export function readTax(form) {
  return readHundredths(form, 'tax_rate', maxTax, 'Enter a tax rate from 0% to 25% with up to two decimal places.');
}

const validAmount = n => Number.isSafeInteger(n) && n >= 0;

function bounded(value, max) {
  if (!validAmount(value) || value > max) {
    const message = 'The price estimate is unavailable. Review your ticket selection.';
    throw Object.assign(new Error(message), { publicMessage: message });
  }
  return value;
}

// Draft quote before any promo. Only the order response can confirm a discount.
export function estimateOrder(items, types, event) {
  const byId = new Map(types.map(type => [type.id, type]));
  const rate = bounded(event?.tax_rate_bps ?? 0, maxTax);
  let subtotal = 0;
  let fees = 0;
  let tax = 0;
  for (const item of items) {
    const type = byId.get(item.ticket_type_id);
    const price = bounded(type?.price_cents, 100_000_000);
    const fee = bounded(type.fee_cents ?? 0, maxFee);
    let quantity = item.quantity;
    if (item.seats !== undefined) {
      quantity = Array.isArray(item.seats) && quantity === undefined ? item.seats.length : undefined;
    }
    const count = bounded(quantity, 1000);
    const ticketTax = Math.floor(((price + fee) * rate + 5000) / 10000);
    subtotal += price * count;
    fees += fee * count;
    tax += ticketTax * count;
  }
  return {
    subtotal_cents: subtotal, discount_cents: 0, fees_cents: fees, tax_cents: tax,
    total_cents: bounded(subtotal + fees + tax, Number.MAX_SAFE_INTEGER),
  };
}

function amountRow(title, amount, { deduction = false, total = false } = {}) {
  if (!validAmount(amount)) return '';
  const value = (deduction && amount ? '−' : '') + money(amount);
  return `<div class="${total ? 'total' : 'receipt-bottom'}"><dt>${title}</dt><dd>${value}</dd></div>`;
}

function recordedRefund(order) {
  if (validAmount(order.refunded_cents)) return order.refunded_cents;
  const voided = order.tickets?.filter(ticket => ticket.status === 'void');
  if (voided?.length && voided.every(ticket => validAmount(ticket.refunded_cents))) {
    return voided.reduce((sum, ticket) => sum + ticket.refunded_cents, 0);
  }
}

export function hasPriceBreakdown(order) {
  return ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents'].some(key => validAmount(order[key])) ||
    validAmount(recordedRefund(order));
}

export function ticketPrice(type, event) {
  return estimateOrder([{ ticket_type_id: type.id, quantity: 1 }], [type], event).total_cents;
}

// Pass the server order, optionally with its complete tickets array for refund amounts.
// Older orders may expose only total_cents. Never fill missing receipt rows from catalog prices.
export function priceBreakdown(order, { showPolicy = true } = {}) {
  const rows = [
    amountRow('Subtotal', order.subtotal_cents),
    amountRow('Discount', order.discount_cents, { deduction: true }),
    amountRow('Service fees', order.fees_cents),
    amountRow('Tax', order.tax_cents),
    amountRow('Total (CAD)', order.total_cents, { total: true }),
    amountRow('Refunded', recordedRefund(order)),
  ].join('');
  return rows ? `<dl aria-label="Price breakdown">${rows}</dl>${showPolicy ? refundPolicy(order) : ''}` : '';
}

export function refundPolicy(order) {
  return order.fees_cents > 0
    ? '<details class="test-outcome"><summary>Refund policy</summary><p class="note">A ticket refund covers the price paid and tax. If the organizer cancels the event, the buyer also gets back the service fee on each ticket that hasn’t already been refunded.</p></details>'
    : '';
}

// The summary already accounts for refunds across all pages of ledger entries.
export function feeLedger(summary) {
  const rows = amountRow('Service fees', summary?.fees_cents) + amountRow('Tax', summary?.tax_cents);
  return rows ? `<dl aria-label="Fees and tax retained">${rows}</dl>` : '';
}
