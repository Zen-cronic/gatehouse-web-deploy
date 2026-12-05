import { salesOpen } from './booking.js';
import { button, field, h, head, link, localId, panel } from './workspace-ui.js';

const labelPattern = /^[A-Za-z0-9-]{1,10}$/;
const statuses = new Map([['available', 'Available'], ['held', 'On hold'], ['sold', 'Sold']]);
const invalid = publicMessage => Object.assign(new Error(publicMessage), { publicMessage });
const unavailable = () => Object.assign(new Error('Seat map unavailable'), { code: 'not_found', status: 404 });

// Creation only. The host owns the role check, and omits both inventory fields on seated edits.
export function seatTypeFields() {
  return field('General admission capacity', 'quantity', { type: 'number', min: 1, max: 1_000_000, step: 1 }) +
    field('Reserved seat labels', 'seats', { type: 'textarea',
      help: 'Enter a capacity for general admission, or list the reserved seats in display order. Separate labels with commas or new lines.' });
}

export function readSeatType(formEl) {
  const value = name => String(formEl.elements.namedItem(name)?.value ?? '').trim();
  const capacity = value('quantity');
  const raw = value('seats');
  if (Boolean(capacity) === Boolean(raw)) throw invalid('Enter either a capacity or reserved seat labels.');
  if (capacity) {
    const quantity = Number(capacity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1_000_000)
      throw invalid('Enter a whole-number capacity between 1 and 1,000,000.');
    return { quantity };
  }
  const seats = raw.split(/[,\r\n]+/).map(label => label.trim());
  if (seats.length > 5000) throw invalid('Enter up to 5,000 seat labels per ticket type.');
  if (seats.some(label => !labelPattern.test(label)))
    throw invalid('Use 1 to 10 letters, digits or hyphens for each seat label.');
  if (new Set(seats.map(label => label.toUpperCase())).size !== seats.length)
    throw invalid('Give each seat a unique label. Uppercase and lowercase count as the same label.');
  return { seats };
}

// Bind editable seats to the account revision and the buyer who selected them.
// The account revision also isolates open tabs before their storage event is delivered.
const prefix = 'gatehouse.reservation.seats:';
function revision() {
  try { return localStorage.getItem('gatehouse.account-change'); } catch { return undefined; }
}
const keyFor = (eventId, typeId) => prefix + JSON.stringify([revision(), eventId, typeId]);
let knownBuyer;

function readChoice(eventId, typeId) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(keyFor(eventId, typeId)));
    if (typeof draft?.buyer === 'string' && draft.buyer && Array.isArray(draft.seats) &&
      draft.seats.length <= 1000 && draft.seats.every(s => typeof s === 'string' && labelPattern.test(s)) &&
      new Set(draft.seats.map(s => s.toUpperCase())).size === draft.seats.length) return draft;
  } catch {}
  return null;
}

// Checkout can pass the guest tag from its freshly resolved session to verify the draft.
export function seatChoice(eventId, typeId, buyer = knownBuyer) {
  const draft = readChoice(eventId, typeId);
  return draft && (buyer === undefined || draft.buyer === buyer) ? draft.seats : [];
}

export function restoreSeatChoice(eventId, item, buyer) {
  if (item.seats && !seatChoice(eventId, item.ticket_type_id, buyer).length) {
    sessionStorage.setItem(keyFor(eventId, item.ticket_type_id), JSON.stringify({ buyer, seats: item.seats }));
  }
}

export function clearSeatChoice(eventId, typeId) {
  try { sessionStorage.removeItem(keyFor(eventId, typeId)); } catch {}
}

let generation = 0;
let active;
const eventHref = id => '#/event/' + localId(id);

function seatControls(seats, selected, open) {
  const groups = [];
  for (let start = 0; start < seats.length; start += 100) {
    const group = seats.slice(start, start + 100);
    const controls = '<div class="desk-actions">' + group.map(({ label, status }) =>
      '<label class="desk-check"><input type="checkbox" name="seat" value="' + h(label) + '"' +
      (selected.has(label) ? ' checked' : '') + (!open || status !== 'available' ? ' disabled' : '') +
      '><span>' + h(label) + (status === 'available' ? '' : ' (' + statuses.get(status) + ')') + '</span></label>'
    ).join('') + '</div>';
    groups.push(seats.length <= 100 ? controls : '<details' + (!start || group.some(s => selected.has(s.label)) ? ' open' : '') +
      '><summary>' + h(group[0].label) + ' to ' + h(group.at(-1).label) + '</summary>' + controls + '</details>');
  }
  return groups.join('');
}

export async function seatPage(ctx, eventId, typeId) {
  const version = ++generation;
  active = null;
  if (![eventId, typeId].every(id => typeof id === 'string' && /^[\w-]{1,255}$/.test(id))) throw unavailable();
  const account = revision();
  const path = 'events/' + localId(eventId);
  const { event, ticket_types } = await ctx.api(path);
  const type = ticket_types.find(item => item.id === typeId);
  if (event.id !== eventId || event.status !== 'published' || type?.seated !== true) throw unavailable();
  const seats = await ctx.list(path + '/ticket-types/' + localId(typeId) + '/seats');
  if (!Array.isArray(seats) || seats.length > 5000 || seats.some(s => typeof s?.label !== 'string' ||
      !labelPattern.test(s.label) || !statuses.has(s.status)) ||
      new Set(seats.map(s => s.label.toUpperCase())).size !== seats.length)
    throw invalid('The seat map could not be loaded. Open the event and try again.');
  const available = new Set(seats.filter(s => s.status === 'available').map(s => s.label));
  const open = salesOpen(type, event);
  const limit = type.max_per_order;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw unavailable();
  let draft = readChoice(eventId, typeId);
  let buyer;
  let keepDraft = false;
  let existingSession = false;
  try {
    existingSession = localStorage.getItem('gatehouse.browser') === 'known' ||
      localStorage.getItem('gatehouse.account') === 'signed-in';
  } catch {}
  if (draft || existingSession) {
    // The seat map is public even if the former booking session has expired.
    try {
      ctx.actor = await ctx.session();
      buyer = ctx.actor.guest;
    } catch (error) {
      keepDraft = ![401, 403].includes(error.status) && error.code !== 'session_changed';
    }
  }
  if (version !== generation || account !== revision()) throw unavailable();
  if (draft) {
    knownBuyer = buyer ?? null;
    draft = readChoice(eventId, typeId);
  }
  const previous = draft && draft.buyer === buyer ? draft.seats : [];
  const selected = open ? previous.filter(s => available.has(s)).slice(0, limit) : [];
  const removed = previous.length > selected.length;
  if (draft && !keepDraft && (draft.buyer !== buyer || removed)) {
    if (selected.length) sessionStorage.setItem(keyFor(eventId, typeId), JSON.stringify({ buyer, seats: selected }));
    else clearSeatChoice(eventId, typeId);
  }
  active = { version, ctx, event, type, available, limit, account, buyer, needsBuyer: existingSession || keepDraft };
  const description = !open ? 'Ticket sales are closed.' : !available.size ? 'No seats are available.' :
    'Choose up to ' + limit + (limit === 1 ? ' seat.' : ' seats.') + ' Your seats are held when you reserve tickets.';
  return '<section class="desk-gateway narrow"><a class="desk-back" href="' + h(eventHref(eventId)) +
    '">Back to event</a>' + head('Choose seats', event.title) + panel(type.name,
      '<form class="desk-form" data-work-form="seat-select" data-seat-map="' + version + '"><p>' + description + '</p>' +
      seatControls(seats, new Set(selected), open) + '<p role="status" data-seat-message>' +
      (keepDraft ? 'Your previous selection could not be loaded. Reopen the map to try again.' :
        removed ? 'Your previous selection has changed. Check the available seats.' : '') +
      '</p><div class="desk-actions">' + (open && available.size ? button('Use selected seats') : '') +
      link('Return to tickets', eventHref(eventId), true) + '</div></form>') + '</section>';
}

function updateCount(event) {
  const input = event.target;
  const form = input.closest('form[data-seat-map]');
  if (input.name !== 'seat' || !form || form.dataset.seatMap !== String(active?.version)) return;
  const count = form.querySelectorAll('input[name="seat"]:checked').length;
  const message = form.querySelector('[data-seat-message]');
  if (count > active.limit) {
    input.checked = false;
    message.textContent = 'You can select up to ' + active.limit + (active.limit === 1 ? ' seat.' : ' seats.');
  } else {
    message.textContent = count + (count === 1 ? ' seat selected.' : ' seats selected.');
  }
}

export async function seatAction(ctx, action, form) {
  const page = active;
  if (action !== 'seat-select' || !page || page.ctx !== ctx || String(page.version) !== form.dataset.seatMap || page.saving)
    throw invalid('Reopen the seat map before saving your selection.');
  page.saving = true;
  try {
    if (page.account === undefined) throw invalid('Allow browser storage to keep your seat selection.');
    if (page.account !== revision()) throw invalid('Your account changed. Reopen the seat map.');
    if (!salesOpen(page.type, page.event)) throw invalid('Ticket sales are closed.');
    const seats = Array.from(form.querySelectorAll('input[name="seat"]:checked'), input => input.value);
    if (seats.length > page.limit) throw invalid('Choose up to ' + page.limit + (page.limit === 1 ? ' seat.' : ' seats.'));
    if (seats.some(s => !page.available.has(s)) || new Set(seats).size !== seats.length)
      throw invalid('Choose available seats only.');
    const { guest: buyer } = await page.ctx.session();
    if (!form.isConnected || active !== page || page.account !== revision()) return;
    if (typeof buyer !== 'string' || !buyer) throw invalid('Reopen the event to confirm your booking session.');
    knownBuyer = buyer;
    if ((page.needsBuyer || page.buyer) && page.buyer !== buyer) {
      throw invalid('Your booking session changed. Reopen the seat map to choose seats.');
    }
    if (seats.length) sessionStorage.setItem(keyFor(page.event.id, page.type.id), JSON.stringify({ buyer, seats }));
    else clearSeatChoice(page.event.id, page.type.id);
    return { go: eventHref(page.event.id) };
  } catch (error) {
    if (error.publicMessage) throw error;
    throw invalid('Your seats could not be saved. Check your session and try again.');
  } finally {
    page.saving = false;
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('change', updateCount);
}
