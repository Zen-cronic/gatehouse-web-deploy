import { createHash } from 'node:crypto';
import { countTickets } from './public/booking.js';
export const failure = (status, code) => Object.assign(new Error(code), { status, code });
export const reservationLimit = 1024 * 1024;
export const confirmationLimit = 8192;
export const guestTag = (token) =>
  createHash('sha256')
    .update('gatehouse attendee session\0')
    .update(token)
    .digest('base64url')
    .slice(0, 24);
export function accountView(user) {
  if (typeof user?.id !== 'string' || !user.id) throw failure(502, 'unavailable');
  const { id, email, name } = user;
  return {
    id,
    email: typeof email === 'string' ? email : undefined,
    name: typeof name === 'string' ? name : undefined,
  };
}
const identifier = /^[\w-]{1,255}$/;
const invalid = () => failure(400, 'validation_error');
export function checkSeatLabels(labels, seen = new Set()) {
  if (!Array.isArray(labels) || !labels.length || labels.length > 5000) throw invalid();
  for (const label of labels) {
    if (typeof label !== 'string' || !/^[A-Za-z0-9-]{1,10}$/.test(label)) throw invalid();
    const normalized = label.toUpperCase();
    if (seen.has(normalized)) throw invalid();
    seen.add(normalized);
  }
}
export function checkReservationItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 20_000)
    throw failure(400, 'validation_error');
  const seatsByType = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).length !== 2 ||
        typeof item.ticket_type_id !== 'string' || !identifier.test(item.ticket_type_id))
      throw invalid();
    if (Object.hasOwn(item, 'seats')) {
      const seen = seatsByType.get(item.ticket_type_id) ?? new Set();
      checkSeatLabels(item.seats, seen);
      seatsByType.set(item.ticket_type_id, seen);
    } else if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw invalid();
  }
}
export function checkBookingBody(input) {
  checkReservationItems(input.items);
  if (Object.hasOwn(input, 'promo_code') && typeof input.promo_code !== 'string') throw invalid();
}

export function pickFields(obj, fields) {
  return Object.fromEntries(fields.filter(key => Object.hasOwn(obj, key)).map(key => [key, obj[key]]));
}
const walletTicketFields = [
  'id', 'event_id', 'ticket_type_id', 'order_id', 'seat', 'status', 'transfer_count',
  'price_cents', 'price_paid_cents', 'fee_cents', 'tax_cents', 'refunded_cents',
];
export const walletTicketSummary = ticket => pickFields(ticket, walletTicketFields);
const receiptTicketFields = [...walletTicketFields, 'holder_email'];
export const ticketSummary = ticket => pickFields(ticket, receiptTicketFields);
export function isHolder(ticket, email) {
  return typeof email === 'string' && email.length > 0 && typeof ticket.holder_email === 'string' &&
    ticket.holder_email.toLowerCase() === email.toLowerCase();
}
export function orderView(order, projectTicket = ticketSummary) {
  try {
    const { id, event_id, status, total_cents, expires_at } = order;
    if (
      typeof id !== 'string' ||
      typeof event_id !== 'string' ||
      typeof status !== 'string' ||
      !Number.isSafeInteger(total_cents)
    )
      throw Error();
    const amounts = pickFields(order, ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents']);
    if (order.refunded_cents != null) amounts.refunded_cents = order.refunded_cents;
    if (Object.values(amounts).some(n => !Number.isSafeInteger(n) || n < 0)) throw Error();
    const items = order.items.map(({ ticket_type_id, quantity, price_cents, unit_price_cents, seats }) => {
      const price = unit_price_cents ?? price_cents;
      if (price !== undefined && (!Number.isSafeInteger(price) || price < 0)) throw Error();
      if (seats != null) {
        checkSeatLabels(seats);
        if (quantity === undefined) quantity = seats.length;
        if (seats.length !== quantity) throw Error();
      }
      return { ticket_type_id, quantity, price_cents: price, unit_price_cents: price, ...(seats && { seats }) };
    });
    countTickets(items);
    // Read the original sale snapshot. Today's prices, fee or tax can differ.
    return { id, event_id, status, total_cents, ...amounts, expires_at, items,
      ...(Array.isArray(order.tickets) && { tickets: order.tickets.map(projectTicket) }) };
  } catch {
    throw failure(502, 'unavailable');
  }
}
export async function createBooking(eventId, token, input, upstream, guest) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw failure(400, 'validation_error');
  const { key, items } = input;
  if (typeof key !== 'string' || key.length > 100 || !identifier.test(key))
    throw failure(400, 'validation_error');
  if (!token) throw failure(401, 'unauthenticated');
  checkBookingBody(input);
  if (typeof input.guest !== 'string') throw failure(400, 'validation_error');
  if (input.guest !== (guest ?? guestTag(token))) throw failure(409, 'session_changed');
  const data = await upstream('/events/' + eventId + '/orders', {
    method: 'POST',
    token,
    key,
    body: { items, ...pickFields(input, ['promo_code']) },
  });
  return orderView(data?.order);
}
