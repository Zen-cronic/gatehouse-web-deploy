export const maxOrderLines = 20_000;
const isQuantity = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 1000;
const isId = (value) => typeof value === 'string' && /^[\w-]{1,255}$/.test(value);
const invalid = () =>
  Object.assign(new Error('validation_error'), { code: 'validation_error', status: 400 });
export function normalizeAttempt(value) {
  if (
    !value ||
    !isId(value.key) ||
    value.key.length > 100 ||
    !Array.isArray(value.items) ||
    !value.items.length ||
    value.items.length > maxOrderLines
  )
    throw invalid();
  const items = value.items.map((item) => {
    if (!item || !isId(item.ticket_type_id)) throw invalid();
    if (item.seats !== undefined) {
      if (
        item.quantity !== undefined ||
        !Array.isArray(item.seats) ||
        !isQuantity(item.seats.length) ||
        !item.seats.every((seat) => typeof seat === 'string' && /^[a-z0-9-]{1,10}$/i.test(seat)) ||
        new Set(item.seats.map((seat) => seat.toUpperCase())).size !== item.seats.length
      )
        throw invalid();
      return { ticket_type_id: item.ticket_type_id, seats: [...item.seats] };
    }
    if (!isQuantity(item.quantity)) throw invalid();
    return { ticket_type_id: item.ticket_type_id, quantity: item.quantity };
  });
  const promo = value.promo_code;
  if (promo !== undefined && (typeof promo !== 'string' || !/^[a-z0-9-]{4,32}$/i.test(promo)))
    throw invalid();
  return { key: value.key, items, ...(promo ? { promo_code: promo.toUpperCase() } : {}) };
}
export function countTickets(items) {
  if (!Array.isArray(items) || !items.every((item) => item && isQuantity(item.quantity)))
    throw invalid();
  const count = items.reduce((n, i) => n + i.quantity, 0);
  if (!Number.isSafeInteger(count)) throw invalid();
  return count;
}
export function salesOpen(type, event, now = Date.now()) {
  return (
    Date.parse(event.starts_at) > now &&
    !(Date.parse(type.sales_start) > now || Date.parse(type.sales_end) <= now)
  );
}
export function available(type, event, now = Date.now()) {
  if (!salesOpen(type, event, now)) return 0;
  return Math.max(0, Math.min(type.remaining, type.max_per_order));
}
export function availablePrices(event, now = Date.now()) {
  return [
    ...new Set(event.types.filter((t) => available(t, event, now) > 0).map((t) => t.price_cents)),
  ].sort((a, b) => a - b);
}
export function expired(order, now = Date.now()) {
  return order?.status === 'pending' && Date.parse(order.expires_at) <= now;
}
const draftPrefix = eventId => 'gatehouse.reservation.' + eventId;
const draftKey = (eventId, guest) => draftPrefix(eventId) + '.' + guest;

function readAttempt(storage, key) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (!isId(value.guest)) throw invalid();
    return { ...normalizeAttempt(value), guest: value.guest,
      ...(typeof value.rejection === 'string' && { rejection: value.rejection }) };
  } catch {
    storage.removeItem(key);
    return null;
  }
}
export function hasDraft(storage, eventId) {
  const legacyKey = draftPrefix(eventId);
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key === legacyKey || key?.startsWith(legacyKey + '.')) return true;
  }
  return false;
}
export function readDraft(storage, eventId, guest) {
  const legacyKey = draftPrefix(eventId);
  const legacy = readAttempt(storage, legacyKey);
  if (legacy) {
    const target = draftKey(eventId, legacy.guest);
    if (!storage.getItem(target)) saveDraft(storage, eventId, legacy);
    storage.removeItem(legacyKey);
  }
  const draft = readAttempt(storage, draftKey(eventId, guest));
  return draft?.guest === guest ? draft : null;
}
export function saveDraft(storage, eventId, attempt, rejection) {
  storage.setItem(draftKey(eventId, attempt.guest),
    JSON.stringify({ ...normalizeAttempt(attempt), guest: attempt.guest, rejection }));
}
export function clearDraft(storage, eventId, guest) {
  storage.removeItem(draftKey(eventId, guest));
}

const paymentKey = id => 'gatehouse.payment.' + id;
export function paymentState(shared, tab, id) {
  const key = paymentKey(id);
  if (tab.getItem(key) === 'checking') {
    if (!shared.getItem(key)) shared.setItem(key, 'checking');
    tab.removeItem(key);
  }
  return shared.getItem(key);
}

export function reconcilePayment(shared, order) {
  const key = paymentKey(order.id);
  if (order.status !== 'pending' && shared.getItem(key) !== 'settled')
    shared.setItem(key, 'settled');
}

export async function submitOrderAction({ shared, tab, locks, order, action, send }) {
  if (!locks) throw Object.assign(new Error(), { code: 'payment_lock_unavailable' });
  const key = paymentKey(order.id);
  return locks.request(key, async () => {
    if (paymentState(shared, tab, order.id) || expired(order)) return;
    shared.setItem(key, action === 'pay' ? 'checking' : 'cancelling');
    try {
      const result = await send();
      if (result?.order?.status && result.order.status !== 'pending')
        shared.setItem(key, 'settled');
    } catch (error) {
      const rejected = ['payment_declined', 'invalid_card', 'unauthenticated',
        'forbidden', 'session_changed', 'rate_limited'].includes(error.code);
      if (rejected && shared.getItem(key) !== 'settled') shared.removeItem(key);
      throw error;
    }
  });
}

export function eventDate(value, zone, options) {
  if (!Number.isFinite(Date.parse(value))) return 'Time unavailable';
  try {
    return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: zone || 'America/Toronto' }).format(new Date(value));
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' }).format(new Date(value)) +
      (options.timeZoneName ? '' : ' UTC');
  }
}
