import { estimateOrder, hasPriceBreakdown, priceBreakdown, refundPolicy, ticketPrice } from './pricing.js';
import { buyerOrderPromo, buyerPromoField } from './promo.js';
import { seatChoice, restoreSeatChoice, clearSeatChoice } from './seats.js';
import { actorHeaders, localFetch, savedValue, storageAvailable } from './browser-request.js';
import {
  available as allowed,
  maxOrderLines,
  salesOpen,
  countTickets,
  expired,
  readDraft,
  saveDraft,
  clearDraft,
  eventDate, hasDraft, paymentState, reconcilePayment, submitOrderAction,
} from './booking.js';
import { catalogFor as metaFor, posterArtFor } from './catalog.js';
import { drawArt } from './art.js';
const main = document.querySelector('main');
const readLook = () =>
  new URLSearchParams(location.search).get('look') === 'calendar' ? 'calendar' : 'poster';
let look = readLook();
function applyLook() {
  document.body.dataset.look = look;
}
applyLook();
let reelPage = 0;
let editSelection;
let promoValue = '';
let generation = 0,
  selected = 'All',
  listings = [],
  menuEvent = null,
  quantities = {},
  inFlight = false,
  deadlineTimer = null,
  currentOrder = null,
  pageActor = null,
  needsActor = false,
  recovered = null;
const errText = {
  invalid_promo_code:
    'This promo code cannot be used for this selection. Edit the code or remove it to continue.',
  promo_code_exhausted:
    'This promo code has reached its limit. Edit or remove the code to continue.',
  promo_code_already_used: 'This account has already used this code. Remove it to continue.',
  seat_unavailable: 'A selected seat is no longer available. Reopen your seat maps to review the available seats. Your other selections are saved.',
  storage_unavailable:
    'Allow browser storage for this site to sign in, reserve tickets or open your bookings.',
  payload_too_large: 'Choose fewer ticket types for this reservation.',
  payment_lock_unavailable: 'Use a browser with Web Locks support to confirm this booking.',
  forbidden:
    'Your role does not allow this action. Return to your workspace for the tools you can use.',
  validation_error: 'Gatehouse could not read this booking. Refresh the page and try again.',
  sold_out: 'Those tickets just sold out. Choose another ticket or event.',
  sales_closed: 'Ticket sales have closed for this event.',
  max_per_order_exceeded: 'Choose fewer tickets for this order.',
  invalid_order_state: 'This reservation has changed. Refresh to see its current status.',
  payment_declined:
    'The test payment was declined. Your tickets stay on hold until the time shown.',
  not_found: 'This event or reservation is no longer available.',
  unauthenticated:
    'Your browser session has expired. Start a new session to reserve tickets again.',
  session_changed:
    'This reservation belongs to an earlier browser session. Open My tickets to check the current session.',
  rate_limited: 'There have been too many requests. Wait a moment and try again.',
  unavailable: 'Gatehouse could not reach the ticket service. Try again.',
};
function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}
const money = (n) =>
  n === 0
    ? 'Free'
    : new Intl.NumberFormat('en-CA', {
        style: 'currency',
        currency: 'CAD',
        minimumFractionDigits: n % 100 === 0 ? 0 : 2,
      }).format(n / 100);
const date = (e, options) => eventDate(e.starts_at, e.timezone, options);
const day = (e) => date(e, { weekday: 'short', month: 'short', day: 'numeric' });
const time = (e) => date(e, { hour: 'numeric', minute: '2-digit' });
const venue = (e) => metaFor(e).venue || 'Venue to be announced';
const place = (e) => [venue(e), metaFor(e).area].filter(Boolean).join(', ');
function poster(event) {
  const art = posterArtFor(event);
  const image = event.cover_url
    ? '<img src="/local/api/events/' +
      encodeURIComponent(event.id) +
      '/cover" alt="" decoding="async">'
    : art
      ? '<img src="/posters/' + art + '.webp" alt="" decoding="async" width="1152" height="768">'
      : '';
  return (
    '<span class="poster" data-cover="' +
    (art || 'unlisted') +
    '" aria-hidden="true"><canvas data-art="' +
    (art || 'paper') +
    '"></canvas>' +
    image +
    '</span>'
  );
}
const linkEvent = (e) => '#/event/' + encodeURIComponent(e.id);
const loading = (label) => '<p class="loading" role="status">' + esc(label) + '</p>';
const areaIcon =
  '<svg width="15" height="17" viewBox="0 0 20 22" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M17 8.5C17 14 10 20 10 20S3 14 3 8.5a7 7 0 1 1 14 0Z"/><circle cx="10" cy="8.5" r="2.4"/></svg>';
// Deploy copy: the service status page is not offered; its address opens the home page.
const route = () => {
  if (/^#\/status(?:[/?]|$)/.test(location.hash))
    history.replaceState(history.state, '', location.pathname + location.search + '#/home');
  return location.hash.slice(1) || (new URLSearchParams(location.search).has('look') ? '/' : '/home');
};
let leaveLanding;
let sessionPromise;
async function req(path, options = {}) {
  const response = await localFetch('/local/' + path, options);
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) sessionPromise = null;
    throw Object.assign(new Error(result.error), { code: result.error, status: response.status });
  }
  return result;
}
const post = (path, body, actor) =>
  req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...actorHeaders(actor) },
    body: JSON.stringify(body || {}),
  });
function session(restart = false) {
  if (!sessionPromise) {
    const start = async () => {
      const version = savedValue('gatehouse.account-change');
      const result = await post('session', {
        expectExisting: savedValue('gatehouse.browser') === 'known',
        ...(restart ? { expectKind: 'guest' } : savedValue('gatehouse.account') === 'signed-in' ? { expectKind: 'named' } : {}),
        restart,
      });
      if (version !== savedValue('gatehouse.account-change')) throw Object.assign(new Error(), { code: 'session_changed' });
      if (result.kind === 'named') localStorage.setItem('gatehouse.account', 'signed-in');
      localStorage.setItem('gatehouse.browser', 'known');
      return result;
    };
    sessionPromise = (
      navigator.locks ? navigator.locks.request('gatehouse-session', start) : start()
    ).catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  const pending = sessionPromise;
  pending.then(result => {
    if (result.kind === 'named' && sessionPromise === pending) sessionPromise = null;
  }, () => {});
  return pending;
}
function render(html) {
  main.innerHTML = html;
  document.body.dataset.cover = main.querySelector('[data-cover]')?.dataset.cover || 'record';
  document.body.dataset.surface = main.querySelector('.feature,.calendar-index,.event-index')
    ? 'discover'
    : 'booking';
  main.removeAttribute('aria-busy');
  main.inert = false;
  void drawArt();
}
function errMsg(err) {
  return err?.publicMessage || errText[err?.code] || errText.unavailable;
}
function showError(err) {
  if (err.code === 'unauthenticated' && savedValue('gatehouse.account') === 'signed-in') {
    render(
      '<section class="message"><h1>Sign in to reopen your bookings</h1><p>Your account session has ended. Sign in with the same email to open your orders and tickets.</p><a class="button" href="#/login">Sign in</a></section>',
    );
    return;
  }
  if (err.code === 'unauthenticated') {
    render(
      '<section class="message"><h1>Your session has expired</h1><p>' +
        esc(errMsg(err)) +
        '</p><div class="actions"><button class="button" data-action="restart">Start new session</button><a class="button secondary" href="#/">Discover events</a></div></section>',
    );
    return;
  }
  render(
    '<section class="message"><h1>Couldn’t open this page</h1><p role="alert">' +
      esc(errMsg(err)) +
      '</p><div class="actions"><button class="button" data-action="retry">Try again</button><a class="button secondary" href="#/">Discover events</a></div></section>',
  );
}
function filters() {
  return (
    '<div class="filters" role="group" aria-label="Filter by category">' +
    [
      'All',
      ...new Set([
        'Music',
        'Print',
        'Film',
        'Workshops',
        ...listings.map((e) => metaFor(e).category).filter(Boolean),
      ]),
    ]
      .map(
        (k) =>
          '<button type="button" class="filter" data-category="' +
          k +
          '" aria-pressed="' +
          (selected === k) +
          '">' +
          k +
          '</button>',
      )
      .join('') +
    '</div>'
  );
}
function displayPrice(e) {
  if (e.detailsUnavailable) return 'Check availability';
  const prices = Array.from(
    new Set(
      e.types
        .filter((type) => allowed(type, e) > 0)
        .map(
          (type) =>
            ticketPrice(type, e),
        ),
    ),
  ).sort((a, b) => a - b);
  if (!prices.length) return 'Tickets unavailable';
  return prices.length > 1 ? 'From ' + money(prices[0]) : money(prices[0]);
}
function rows(events) {
  return events
    .map((e) => {
      const calendar = look === 'calendar';
      const price = '<span class="price">' + esc(displayPrice(e)) + '</span>';
      const dayLabel = calendar ? date(e, { weekday: 'short' }) : day(e);
      const dateBlock = calendar
        ? '<span class="daybox"><b>' +
          date(e, { day: 'numeric' }) +
          '</b><small>' +
          date(e, { month: 'short' }) +
          '</small></span>'
        : '';
      return (
        '<a class="listrow" href="' +
        linkEvent(e) +
        '">' +
        dateBlock +
        poster(e) +
        '<div class="rowcopy"><div class="date">' +
        esc(dayLabel) +
        ' at ' +
        esc(time(e)) +
        '</div><h3>' +
        esc(e.title) +
        '</h3><p class="venue">' +
        esc(place(e)) +
        '</p>' +
        (calendar ? price : '') +
        '</div>' +
        (calendar ? '' : price) +
        '</a>'
      );
    })
    .join('');
}
async function getEvents() {
  const response = await req('events');
  const details = await Promise.all(
    response.events.map((e) =>
      req('events/' + encodeURIComponent(e.id)).catch((err) => {
        if (err.code === 'not_found') return null;
        return { event: e, tickets: [], detailsUnavailable: true };
      }),
    ),
  );
  return details
    .filter(Boolean)
    .map((row) => ({
      ...row.event,
      types: row.tickets,
      detailsUnavailable: Boolean(row.detailsUnavailable),
    }))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}
function discover() {
  onDeadline(
    listings.flatMap((e) => [
      e.starts_at,
      e.ends_at,
      ...e.types.flatMap((t) => [t.sales_start, t.sales_end]),
    ]),
    () => {
      if (route() === '/') discover();
    },
  );
  const matches = listings.filter(
    (e) =>
      Date.parse(e.ends_at || e.starts_at) > Date.now() &&
      (selected === 'All' || metaFor(e).category === selected),
  );
  const featuredEvents = [
    ...matches.filter((e) => metaFor(e).art),
    ...matches.filter((e) => !metaFor(e).art),
  ];
  const feature = look === 'poster' && selected === 'All' ? featuredEvents[0] : null;
  const remainder = feature ? matches.filter((e) => e.id !== feature.id) : matches;
  const title = feature ? 'More events' : 'Upcoming events';
  const views =
    '<div class="view-switch" role="group" aria-label="Event layout">' +
    ['poster', 'calendar']
      .map(
        (mode) =>
          '<button type="button" data-look="' +
          mode +
          '" aria-pressed="' +
          (look === mode) +
          '">' +
          (mode === 'poster' ? 'Poster' : 'Calendar') +
          '</button>',
      )
      .join('') +
    '</div>';
  const head =
    '<div class="intro"><h1>Discover events</h1><div class="discovery-tools"><span class="location">' +
    areaIcon +
    'Toronto, ON</span>' +
    views +
    '</div></div>';
  const hero = feature
    ? '<article class="feature">' +
      poster(feature) +
      '<div class="feature-copy"><p class="date">' +
      esc(day(feature)) +
      ' at ' +
      esc(time(feature)) +
      '</p><h2>' +
      esc(feature.title) +
      '</h2><p class="venue">' +
      esc(place(feature)) +
      '</p><a class="button feature-button" href="' +
      linkEvent(feature) +
      '">View event</a><span class="feature-price">' +
      esc(displayPrice(feature)) +
      '</span></div></article>'
    : '';
  const coverEvents = featuredEvents.filter((e) => metaFor(e).art);
  const reelEvents = coverEvents.length ? coverEvents : featuredEvents.slice(0, 4);
  const pages = Math.ceil(reelEvents.length / 4);
  reelPage = Math.min(reelPage, Math.max(0, pages - 1));
  const reel =
    look === 'calendar' && selected === 'All' && matches.length
      ? '<div class="calendar-reel" role="group" aria-label="Browse event covers"><div class="film-frames">' +
        reelEvents
          .slice(reelPage * 4, (reelPage + 1) * 4)
          .map(
            (e) =>
              '<a href="' +
              linkEvent(e) +
              '" aria-label="View ' +
              esc(e.title) +
              '">' +
              poster(e) +
              '</a>',
          )
          .join('') +
        '</div></div>' +
        (pages > 1
          ? '<div class="cover-pages" role="group" aria-label="Calendar cover pages">' +
            Array.from(
              { length: pages },
              (_, index) =>
                '<button type="button" class="filter" data-reel-page="' +
                index +
                '" aria-pressed="' +
                (index === reelPage) +
                '">Covers ' +
                (index * 4 + 1) +
                '–' +
                Math.min(reelEvents.length, (index + 1) * 4) +
                '</button>',
            ).join('') +
            '</div>'
          : '')
      : '';
  render(
    '<div class="discovery-hero">' +
      head +
      reel +
      hero +
      '</div>' +
      '<section class="' +
      (look === 'calendar' ? 'calendar-index' : 'event-index') +
      '"><div class="list-head"><h2>' +
      title +
      '</h2>' +
      filters() +
      '</div>' +
      (matches.some((e) => e.detailsUnavailable)
        ? '<p class="note">Some ticket prices could not load. Open an event to check availability.</p>'
        : '') +
      (remainder.length
        ? '<div class="event-rows">' + rows(remainder) + '</div>'
        : '<p class="empty">' +
          (feature ? 'More dates will appear here.' : 'There are no events in this category.') +
          '</p>') +
      '</section>',
  );
}
function onDeadline(dates, callback) {
  clearTimeout(deadlineTimer);
  const now = Date.now(),
    next = dates
      .map((d) => Date.parse(d))
      .filter((n) => n > now)
      .sort((a, b) => a - b)[0];
  if (next) deadlineTimer = setTimeout(callback, Math.min(next - now + 10, 2147483647));
}
const paymentUncertain = id => Boolean(paymentState(localStorage, sessionStorage, id));
let paymentChecks = 0;
function optionalEvent(id) {
  return req('events/' + encodeURIComponent(id)).catch(() => null);
}
const back = '<div class="subhead"><a class="back" href="#/">All events</a></div>';
function selectedItems(types) {
  if (recovered) return recovered.items;
  return types.flatMap((type) => {
    if (type.seated) {
      const seats = seatChoice(menuEvent.event.id, type.id, pageActor?.guest ?? null);
      return seats.length ? [{ ticket_type_id: type.id, seats }] : [];
    }
    const quantity = quantities[type.id] || 0;
    return quantity ? [{ ticket_type_id: type.id, quantity }] : [];
  });
}
function matchesSeats(eventId, item, guest) {
  const seats = seatChoice(eventId, item.ticket_type_id, guest);
  return seats.length === item.seats.length && seats.every((seat, index) => seat === item.seats[index]);
}
function reopenCart(eventId, draft) {
  for (const item of draft.items) restoreSeatChoice(eventId, item, draft.guest);
  quantities = Object.fromEntries(draft.items.map(item => [item.ticket_type_id, itemCount(item)]));
  promoValue = draft.promo_code || '';
  recovered = null;
  clearDraft(sessionStorage, eventId, draft.guest);
}
const itemCount = (item) => item.seats?.length ?? item.quantity;
function selectionQuote(types) {
  const items = selectedItems(types);
  const typeIds = new Set(types.map(type => type.id));
  const knownItems = items.filter(item => typeIds.has(item.ticket_type_id));
  const full = estimateOrder(knownItems, types, menuEvent.event);
  const count = items.reduce((sum, item) => sum + itemCount(item), 0);
  return {
    total: full.total_cents,
    count,
    action: recovered
      ? 'Check my reservation'
      : full.total_cents
        ? 'Reserve tickets'
        : 'Get tickets',
  };
}
function detail() {
  const e = menuEvent.event,
    types = menuEvent.tickets;
  if (!recovered)
    for (const t of types) quantities[t.id] = Math.min(quantities[t.id] || 0, allowed(t, e));
  onDeadline([e.starts_at, ...types.flatMap((t) => [t.sales_start, t.sales_end])], () => {
    if (!inFlight) detail();
  });
  const lines = types
    .map((t) => {
      const qty = quantities[t.id] || 0,
        max = allowed(t, e);
      const upcoming = Date.parse(t.sales_start) > Date.now();
      const label = max
        ? ''
        : upcoming
          ? 'Sales open ' + day({ starts_at: t.sales_start, timezone: e.timezone })
          : t.remaining === 0
            ? 'Sold out'
            : 'Sales closed';
      return (
        '<div class="quantity"><div><strong>' +
        esc(t.name) +
        '</strong><small>' +
        esc(money(ticketPrice(t, e))) +
        (label ? ', ' + label : '') +
        '</small>' +
        (t.remaining === 0 && Date.parse(e.starts_at) > Date.now() && e.status === 'published'
          ? '<a class="desk-back" href="#/queue/' +
            encodeURIComponent(e.id) +
            '/' +
            encodeURIComponent(t.id) +
            '">Ticket waitlist</a>'
          : '') +
        (t.seated
          ? '</div><div class="seat-choice">' +
            (recovered
              ? '<span>Saved seat selection</span>'
              : '<a class="button secondary" data-seat-link href="#/seats/' +
                encodeURIComponent(e.id) +
                '/' +
                encodeURIComponent(t.id) +
                '">Choose seats</a>') +
            '<small>' +
            esc(
              (
                recovered?.items.find((i) => i.ticket_type_id === t.id)?.seats ||
                seatChoice(e.id, t.id, pageActor?.guest ?? null)
              ).join(', '),
            ) +
            '</small></div></div>'
          : '</div><div class="stepper"><button type="button" data-qty="-1" data-type="' +
            esc(t.id) +
            '" aria-label="Remove one ' +
            esc(t.name) +
            ' ticket" ' +
            (qty && !recovered ? '' : 'disabled') +
            '>−</button><output aria-label="Quantity">' +
            qty +
            '</output><button type="button" data-qty="1" data-type="' +
            esc(t.id) +
            '" aria-label="Add one ' +
            esc(t.name) +
            ' ticket" ' +
            (qty < max && !recovered ? '' : 'disabled') +
            '>+</button></div></div>')
      );
    })
    .join('');
  const { total, count, action } = selectionQuote(types);
  render(
    back +
      '<article class="detail">' +
      poster(e) +
      '<div class="details"><p class="date">' +
      esc(day(e)) +
      ' at ' +
      esc(time(e)) +
      '</p><h1>' +
      esc(e.title) +
      '</h1><p class="venue">' +
      esc(place(e)) +
      '</p><h2>Choose tickets</h2>' +
      lines +
      (Number.isInteger(e.tax_rate_bps)
        ? buyerPromoField(recovered || { promo_code: promoValue }) +
          '<p class="note">The estimate includes fees and tax. Any promo discount appears on your reservation.</p>'
        : '') +
      '<div class="total" role="status" aria-live="polite" aria-atomic="true"><span>Total (CAD)</span><span data-total>' +
      esc(money(total)) +
      '</span></div><button class="button" data-action="reserve" ' +
      (count ? '' : 'disabled') +
      '>' +
      action +
      '</button><div id="feedback" aria-live="polite"></div><h2>About the event</h2><p>' +
      esc(e.description) +
      '</p></div></article>',
  );
}
const statusText = {
  pending: 'Reserved',
  paid: 'Paid',
  cancelled: 'Cancelled',
  expired: 'Expired',
  partially_refunded: 'Partially refunded',
  refunded: 'Refunded',
  valid: 'Booked',
  checked_in: 'Checked in',
  void: 'Void',
};
function checkout(order, event, tickets) {
  const state = paymentState(localStorage, sessionStorage, order.id);
  const checking = Boolean(state);
  const pending = order.status === 'pending';
  const eventTitle = event?.title || 'Event';
  const heading = pending && !order.can_manage ? 'Reservation details' : pending
    ? checking
      ? (state === 'cancelling' ? 'Checking your cancellation' : 'Checking your payment')
      : 'Confirm your booking'
    : order.status === 'paid'
      ? 'Your tickets are ready'
      : 'Reservation ' + (statusText[order.status] || order.status).toLowerCase();
  const qty = countTickets(order.items);
  const seatLabels = pending
    ? order.items.flatMap(item => item.seats || [])
    : tickets.filter(ticket => ticket.is_holder !== false && ['valid', 'checked_in'].includes(ticket.status)).map(ticket => ticket.seat).filter(Boolean);
  const seatLine = seatLabels.length
    ? '<p>' + (seatLabels.length === 1 ? 'Seat ' : 'Seats ') + seatLabels.map(esc).join(', ') + '</p>'
    : '';
  if (['paid', 'partially_refunded', 'refunded'].includes(order.status)) {
    const valid = tickets.filter((t) => t.status === 'valid' && t.is_holder !== false).length;
    const checked = tickets.filter(
      (t) => t.status === 'checked_in' && t.is_holder !== false,
    ).length;
    const title = valid
      ? 'Your tickets are ready'
      : checked
        ? 'Your visit is recorded'
        : 'Booking receipt';
    return (
      back +
      '<section class="checkout issued"><h1>' +
      title +
      '</h1><div class="ticket-slip"><div class="ticket-art">' +
      (event ? poster(event) : '') +
      '</div><div class="ticket-main"><p class="date">' +
      (event ? esc(day(event)) + ' at ' + esc(time(event)) : 'Booked event') +
      '</p><h2>' +
      esc(eventTitle) +
      '</h2><p>' +
      esc(event ? place(event) : '') +
      '</p></div><div class="ticket-stub"><span>Admit</span><strong>' +
      valid +
      '</strong></div></div>' +
      seatLine +
      (checked
        ? '<p>' +
          checked +
          (checked === 1 ? ' ticket checked in.' : ' tickets checked in.') +
          '</p>'
        : '') +
      (order.status.includes('refunded') ? '<p>' + esc(statusText[order.status]) + '</p>' : '') +
      (hasPriceBreakdown({ ...order, tickets: order.tickets || tickets })
        ? priceBreakdown({ ...order, tickets: order.tickets || tickets })
        : '<div class="receipt-bottom"><span>Total (CAD) <strong>' +
          esc(money(order.total_cents)) +
          '</strong></span></div>') +
      (order.tickets || tickets)
        .filter((t) => t.is_holder === false && t.holder_email)
        .map(
          (t) =>
            '<p>Transferred to ' +
            esc(t.holder_email) +
            (t.seat ? ' / Seat ' + esc(t.seat) : '') +
            '</p>',
        )
        .join('') +
      '<div class="receipt-bottom"><a class="button" href="#/tickets">View my tickets</a></div>' +
      (valid
        ? '<button class="button secondary" type="button" data-show-codes aria-expanded="false" aria-controls="admission-codes">Show entry codes</button><div id="admission-codes" aria-live="polite"></div>'
        : '') +
      '</section>'
    );
  }
  const expires = pending
    ? eventDate(order.expires_at, event?.timezone, {
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })
    : '';
  return (
    back +
    '<section class="checkout"><h1>' +
    esc(heading) +
    '</h1>' +
    (pending ? '<p>Tickets are held until ' + esc(expires) + '.</p>' : '') +
    '<div class="summary">' +
    (event ? poster(event) : '') +
    '<div><h2>' +
    esc(eventTitle) +
    '</h2><small>' +
    (event ? esc(day(event)) + ' at ' + esc(time(event)) + '<br>' : '') +
    qty +
    ' ' +
    (qty === 1 ? 'ticket' : 'tickets') +
    '</small>' + seatLine + '</div></div>' +
    (hasPriceBreakdown(order)
      ? priceBreakdown(order, { showPolicy: false })
      : '<div class="total"><span>Total (CAD)</span><span>' +
        money(order.total_cents) +
        '</span></div>') +
    (pending && order.can_manage && checking
      ? '<p role="status">Your booking update has not arrived. Check again for your tickets. If the hold expires, check My tickets before reserving again.</p><div class="actions"><button class="button" data-action="refreshPayment">' + (state === 'cancelling' ? 'Check cancellation status' : 'Check payment status') + '</button><a href="#/tickets" class="button secondary">My tickets</a></div>'
      : pending && order.can_manage
        ? '<p class="note">This uses a test payment. No money will be charged.</p><div class="actions"><button class="button" data-action="pay">Confirm test payment</button><button class="button secondary" data-action="cancel">Cancel reservation</button></div><details class="test-outcome"><summary>Test payment options</summary><label class="desk-field">Test result<select id="payment-outcome"><option value="approve">Approve payment</option><option value="decline">Decline payment</option></select></label></details>'
        : '<a class="button" href="#/tickets">View my tickets</a>') +
    refundPolicy(order) + '<div id="feedback" aria-live="polite"></div></section>'
  );
}
function wallet(data) {
  const byId = new Map(listings.map((e) => [e.id, e]));
  const grouped = new Map();
  data.tickets.forEach((t) => {
    const key = t.order_id + '|' + t.event_id + '|' + t.ticket_type_id + '|' + t.status;
    const item = grouped.get(key) || { ...t, count: 0, tickets: [] };
    item.count++;
    item.tickets.push(t);
    grouped.set(key, item);
  });
  const ownOrders = new Set(data.orders.map((o) => o.id));
  const pending = data.orders.filter((o) => o.status === 'pending');
  const items = [...grouped.values()]
    .map((t, index) => {
      const e = byId.get(t.event_id),
        name = e?.types.find((k) => k.id === t.ticket_type_id)?.name || 'Admission';
      return (
        '<article class="wallet-line">' +
        (e ? poster(e) : '') +
        '<div><p class="date">' +
        (e ? esc(day(e)) + ' at ' + esc(time(e)) : 'Event no longer listed') +
        '</p><h2>' +
        esc(e?.title || 'Unlisted event') +
        '</h2><p>' +
        t.count +
        ' × ' +
        esc(name) +
        '</p><span class="status">' +
        esc(statusText[t.status] || t.status) +
        '</span>' +
        (ownOrders.has(t.order_id)
          ? '<a class="button secondary booking-link" href="#/order/' +
            encodeURIComponent(t.order_id) +
            '">View booking</a>'
          : '') +
        t.tickets
          .filter((ticket) => ticket.id && Number.isInteger(ticket.transfer_count))
          .map(
            (ticket, i) =>
              '<a class="button secondary booking-link" href="#/ticket/' +
              encodeURIComponent(ticket.id) +
              '">Ticket ' +
              (ticket.seat ? 'seat ' + esc(ticket.seat) : String(i + 1)) +
              ' details</a>',
          )
          .join('') +
        (t.status === 'valid'
          ? '<button type="button" class="button secondary booking-link" data-show-codes data-group-event="' +
            esc(t.event_id) +
            '" data-group-type="' +
            esc(t.ticket_type_id) +
            '" data-group-order="' +
            esc(t.order_id || '') +
            '" aria-expanded="false" aria-controls="wallet-codes-' +
            index +
            '">Show entry codes</button><div id="wallet-codes-' +
            index +
            '" aria-live="polite"></div>'
          : '') +
        '</div></article>'
      );
    })
    .join('');
  const holds = pending
    .map(
      (o) =>
        '<div class="wallet-line"><div><strong>' +
        esc(byId.get(o.event_id)?.title || 'Unlisted event') +
        '</strong><p>Held for payment</p></div><a class="button secondary price" href="#/order/' +
        encodeURIComponent(o.id) +
        '">View reservation</a></div>',
    )
    .join('');
  return (
    '<section class="wallet"><h1>My tickets</h1><p class="note">' +
    (savedValue('gatehouse.account') === 'signed-in'
      ? 'Tickets you hold appear here, including tickets transferred to you.'
      : 'Your guest bookings are saved in this browser.') +
    '</p>' +
    '<div class="desk-actions"><a class="desk-back" href="#/orders">View order history</a>' +
    '<button class="button secondary" type="button" data-refresh-wallet>Refresh tickets</button></div>' +
    (holds ? '<h2>Reservations</h2>' + holds : '') +
    (items
      ? (pending.length ? '<h2>Tickets</h2>' : '') + items
      : '<p class="empty">You haven’t booked any tickets yet.</p><a class="button" href="#/">Discover events</a>') +
    '</section>'
  );
}
let renderedRoute;
let visibleScrollEntry;
const scrollPositions = new Map();
const scrollEntry = () => window.navigation?.currentEntry?.key || location.href;
window.addEventListener('scroll', () => {
  if (!main.inert && visibleScrollEntry === scrollEntry()) {
    scrollPositions.set(visibleScrollEntry, window.scrollY);
  }
}, { passive: true });

async function navigate(focus = false, scrollY = 0) {
  leaveLanding?.();
  leaveLanding = undefined;
  clearTimeout(deadlineTimer);
  currentOrder = null;
  pageActor = null;
  const gen = ++generation,
    path = route();
  // Only public views may stay on screen while the destination loads. Removing a
  // protected view also disconnects any pending updates to entry codes or host forms.
  const retainView = renderedRoute === '/home' || renderedRoute === '/' ||
    /^\/event\/[\w-]+$/.test(renderedRoute);
  renderedRoute = path;
  visibleScrollEntry = undefined;
  main.setAttribute('aria-busy', 'true');
  main.inert = true;
  if (inFlight || !retainView) main.innerHTML = loading('Loading…');
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (
      path !== '/home' && a.dataset.nav ===
      (path.startsWith('/host')
        ? 'host'
        : /^\/(login|signup|account)/.test(path)
          ? 'account'
          : /^\/(tickets|order)/.test(path)
            ? 'tickets'
            : 'events')
    )
      a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  try {
    if (path === '/home') {
      const {landingPage, enhanceLanding} = await import('./landing.js');
      if (gen !== generation) return;
      main.innerHTML = landingPage();
      document.body.dataset.surface = 'landing';
      main.removeAttribute('aria-busy');
      main.inert = false;
      leaveLanding = enhanceLanding(main, () => req('events'));
    } else if (
      /^\/(?:login|signup|account|orders|queue|seats|ticket|host|status|organization)(?:\/|$)/.test(
        path,
      )
    ) {
      const workspace = await import('./workspace.js');
      if (gen !== generation || path !== route()) return;
      const page = await workspace.workspacePage(path, session);
      if (gen !== generation) return;
      render(page);
      document.body.dataset.surface = 'workspace';
      workspace.clearFlash();
    } else if (path === '/') {
      const events = await getEvents();
      if (gen !== generation) return;
      listings = events;
      discover();
    } else if (/^\/event\/[\w-]+$/.test(path)) {
      const result = await req('events/' + path.split('/')[2]);
      if (gen !== generation) return;
      menuEvent = result;
      quantities = {};
      promoValue = '';
      const first =
        !result.tickets.some((t) => t.seated) &&
        result.tickets.find((t) => allowed(t, result.event) > 0);
      if (first) quantities[first.id] = 1;
      let actor;
      needsActor = storageAvailable() && (hasDraft(sessionStorage, result.event.id) ||
        savedValue('gatehouse.account') === 'signed-in' || savedValue('gatehouse.browser') === 'known');
      if (needsActor) {
        actor = await session().catch(() => null);
        if (gen !== generation) return;
      }
      pageActor = actor;
      const cart = editSelection;
      if (cart?.id === result.event.id) editSelection = null;
      if (cart?.id === result.event.id && cart.revision === savedValue(accountVersionKey) &&
          (cart.guest ? cart.guest === actor?.guest : !cart.needsActor && actor?.kind !== 'named')) {
        quantities = { ...cart.quantities };
        promoValue = cart.promo;
      }
      const draft = actor ? readDraft(sessionStorage, result.event.id, actor.guest) : null;
      recovered = draft;
      if (draft?.rejection) reopenCart(result.event.id, draft);
      else if (draft) quantities = Object.fromEntries(draft.items.map(item => [item.ticket_type_id, itemCount(item)]));
      detail();
      if (draft?.rejection) feedback(errMsg({ code: draft.rejection }));
    } else if (path === '/tickets') {
      const actor = await session();
      if (gen !== generation) return;
      const data = await req('wallet', { headers: actorHeaders(actor) });
      if (gen !== generation) return;
      pageActor = actor;
      render(wallet(data));
      const ids = [...new Set([...data.tickets, ...data.orders].map((item) => item.event_id))];
      const eventRows = await Promise.all(ids.map(optionalEvent));
      if (gen !== generation) return;
      const obtained = eventRows.filter(Boolean).map((x) => ({ ...x.event, types: x.tickets }));
      listings = [...new Map([...listings, ...obtained].map((e) => [e.id, e])).values()];
      render(wallet(data));
    } else if (/^\/order\/[\w-]+$/.test(path)) {
      const actor = await session();
      if (gen !== generation) return;
      const { order, tickets = [] } = await req('orders/' + path.split('/')[2], { headers: actorHeaders(actor) });
      if (gen !== generation) return;
      pageActor = actor;
      paymentState(localStorage, sessionStorage, order.id);
      reconcilePayment(localStorage, order);
      currentOrder = order;
      const cached = listings.find((e) => e.id === order.event_id);
      if (!expired(order)) render(checkout(order, cached, tickets));
      const result = await optionalEvent(order.event_id);
      if (gen !== generation) return;
      if (expired(order)) {
        render(
          '<section class="message"><h1>Your hold has ended</h1><p>Refresh to see the latest booking status.</p><button class="button" data-action="retry">Refresh booking</button></section>',
        );
      } else {
        const outcome = document.querySelector('#payment-outcome')?.value;
        render(checkout(order, result?.event || cached, tickets));
        const selector = document.querySelector('#payment-outcome');
        if (selector && outcome) selector.value = outcome;
        if (order.status === 'pending') {
          const dates = [order.expires_at];
          if (paymentUncertain(order.id) && paymentChecks < 4) {
            paymentChecks++;
            dates.push(new Date(Date.now() + 1500 * paymentChecks).toISOString());
          }
          onDeadline(dates, () => {
            if (route() === path && !inFlight) void navigate();
          });
        }
      }
    } else {
      throw Object.assign(new Error(), { code: 'not_found' });
    }
  } catch (err) {
    if (gen !== generation) return;
    showError(err);
  }
  document.title = (main.querySelector('h1')?.textContent || 'Events') + ' | Gatehouse';
  visibleScrollEntry = scrollEntry();
  if (focus) {
    window.scrollTo(0, scrollY);
    main.focus({ preventScroll: true });
  }
}
function feedback(text) {
  const el = document.querySelector('#feedback');
  if (el) {
    el.className = 'alert';
    el.textContent = text;
  }
}
main.addEventListener('input', (ev) => {
  if (ev.target.name === 'promo_code') promoValue = ev.target.value;
});
main.addEventListener('click', async (ev) => {
  if (!inFlight && ev.target.closest('[data-seat-link]') && menuEvent)
    editSelection = { id: menuEvent.event.id, guest: pageActor?.guest, needsActor, revision: savedValue(accountVersionKey), quantities: { ...quantities }, promo: promoValue };
  const button = ev.target.closest('button');
  if (!button || button.disabled || inFlight) return;
  if (button.hasAttribute('data-show-codes')) {
    const target = button.nextElementSibling;
    if (button.getAttribute('aria-expanded') === 'true') {
      target.replaceChildren();
      button.setAttribute('aria-expanded', 'false');
      button.textContent = 'Show entry codes';
      return;
    }
    const codeView = generation;
    const group = button.dataset.groupEvent;
    const orderId = group ? button.dataset.groupOrder : currentOrder?.id;
    if (!group && !orderId) return;
    button.disabled = true;
    try {
      const headers = actorHeaders(pageActor);
      const workspace = await import('./workspace.js');
      const tickets = (await workspace.list('me/tickets', path => workspace.api(path, { headers }))).filter(
        (t) =>
          t.status === 'valid' &&
          t.code &&
          (group
            ? t.event_id === group &&
              t.ticket_type_id === button.dataset.groupType &&
              (t.order_id || '') === orderId
            : t.order_id === orderId),
      );
      if (!button.isConnected || codeView !== generation) return;
      target.innerHTML = tickets.length
        ? tickets
            .map(
              (t, i) =>
                '<p class="admission-code"><b>Ticket ' +
                (i + 1) +
                '</b><code>' +
                esc(t.code) +
                '</code></p>',
            )
            .join('')
        : '<p>No entry codes are available for this account.</p>';
      button.setAttribute('aria-expanded', 'true');
      button.textContent = 'Hide entry codes';
    } catch {
      if (button.isConnected && codeView === generation) target.textContent = 'Entry codes could not load. Try again.';
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (button.hasAttribute('data-refresh-wallet')) {
    button.disabled = true;
    await navigate();
    main.querySelector('[data-refresh-wallet]')?.focus({ preventScroll: true });
    return;
  }
  if (button.hasAttribute('data-look')) {
    const mode = button.dataset.look;
    if (look !== mode) {
      const url = new URL(location.href);
      url.searchParams.set('look', mode);
      scrollPositions.set(scrollEntry(), window.scrollY);
      history.pushState(null, '', url);
      visibleScrollEntry = scrollEntry();
      look = mode;
      applyLook();
      discover();
      main.querySelector('button[data-look="' + mode + '"]').focus({ preventScroll: true });
    }
    return;
  }
  if (button.hasAttribute('data-reel-page')) {
    reelPage = Number(button.dataset.reelPage);
    discover();
    main.querySelector('[data-reel-page="' + reelPage + '"]')?.focus({ preventScroll: true });
    return;
  }
  if (button.hasAttribute('data-category')) {
    selected = button.dataset.category;
    discover();
    [...main.querySelectorAll('[data-category]')]
      .find((b) => b.dataset.category === selected)
      ?.focus({ preventScroll: true });
    return;
  }
  if (button.hasAttribute('data-qty')) {
    const type = menuEvent.tickets.find((t) => t.id === button.dataset.type);
    if (!type) return;
    if (
      Number(button.dataset.qty) > 0 &&
      !quantities[type.id] &&
      Object.values(quantities).filter((q) => q > 0).length >= maxOrderLines
    ) {
      feedback(
        'A booking can contain up to 20,000 ticket types. Remove a type before adding another.',
      );
      return;
    }
    quantities[type.id] = Math.max(
      0,
      Math.min(
        allowed(type, menuEvent.event),
        (quantities[type.id] || 0) + Number(button.dataset.qty),
      ),
    );
    const stepper = button.closest('.stepper');
    const quantity = quantities[type.id];
    stepper.querySelector('output').textContent = quantity;
    const remove = stepper.querySelector('[data-qty="-1"]');
    const add = stepper.querySelector('[data-qty="1"]');
    remove.disabled = !quantity;
    add.disabled = quantity >= allowed(type, menuEvent.event);
    const quote = selectionQuote(menuEvent.tickets);
    main.querySelector('[data-total]').textContent = money(quote.total);
    const reserve = main.querySelector('[data-action="reserve"]');
    reserve.textContent = quote.action;
    reserve.disabled = !quote.count;
    if (button.disabled) stepper.querySelector('button:enabled')?.focus({ preventScroll: true });
    return;
  }
  const act = button.dataset.action;
  if (act === 'restart') {
    button.disabled = true;
    try {
      sessionPromise = null;
      await session(true);
      if (route().startsWith('/order/')) location.hash = '/tickets';
      else await navigate(true);
    } catch (err) {
      showError(err);
    }
    return;
  }
  if (act === 'refreshPayment') {
    paymentChecks = 0;
    void navigate(true);
    return;
  }
  if (act === 'retry') {
    sessionPromise = null;
    void navigate(true);
    return;
  }
  if (!['reserve', 'cancel', 'pay'].includes(act)) return;
  const previous = route(),
    gen = generation,
    revision = savedValue(accountVersionKey);
  const unchanged = () => route() === previous && generation === gen && revision === savedValue(accountVersionKey);
  const bookingEvent = act === 'reserve' ? menuEvent : null;
  let promo = {};
  if (bookingEvent && !recovered) {
    try {
      promo = buyerOrderPromo(promoValue);
    } catch (err) {
      feedback(err.publicMessage);
      main.querySelector('[name=promo_code]')?.focus();
      return;
    }
  }
  const exact = bookingEvent
    ? recovered || {
        key: crypto.randomUUID(),
        items: selectedItems(bookingEvent.tickets),
        ...promo,
      }
    : null;
  const fromStorage = Boolean(recovered);
  const staleChoice = () =>
    !fromStorage &&
    bookingEvent &&
    !exact.items.every((i) => {
      const type = bookingEvent.tickets.find((t) => t.id === i.ticket_type_id);
      return type && itemCount(i) <= allowed(type, bookingEvent.event);
    });
  const decline = document.querySelector('#payment-outcome')?.value === 'decline';
  const order = currentOrder;
  inFlight = true;
  main.querySelectorAll('button').forEach((b) => {
    if (!b.disabled) {
      b.disabled = true;
      b.dataset.busy = 'true';
    }
  });
  try {
    if (act === 'pay' || act === 'cancel') clearTimeout(deadlineTimer);
    const identity = await session();
    if (!unchanged()) return;
    if (bookingEvent) {
      const previousAttempt = readDraft(sessionStorage, bookingEvent.event.id, identity.guest);
      if ((!pageActor && (needsActor || identity.kind === 'named')) ||
          (pageActor && pageActor.guest !== identity.guest) ||
          (!fromStorage && previousAttempt) ||
          (fromStorage && (exact.guest !== identity.guest || previousAttempt?.key !== exact.key || previousAttempt.rejection))) {
        await navigate(true);
        return;
      }
      if (
        fromStorage &&
        !exact.items.every((i) => {
          const type = bookingEvent.tickets.find((t) => t.id === i.ticket_type_id);
          return type && salesOpen(type, bookingEvent.event);
        })
      ) {
        clearDraft(sessionStorage, bookingEvent.event.id, identity.guest);
        recovered = null;
        location.hash = '/tickets';
        return;
      }
      if (
        !fromStorage &&
        exact.items.some(
          (i) =>
            i.seats && !matchesSeats(bookingEvent.event.id, i, identity.guest),
        )
      ) {
        feedback('Choose seats again for the current account.');
        return;
      }
      pageActor = identity;
      exact.guest = identity.guest;
      if (staleChoice()) {
        detail();
        feedback('Ticket availability has changed. Review your selection.');
        return;
      }
      saveDraft(sessionStorage, bookingEvent.event.id, exact);
      try {
        const data = await post('events/' + bookingEvent.event.id + '/orders', exact, identity);
        const openReceipt = unchanged();
        // A buyer who returned to this event can still check using the submitted key.
        if (openReceipt || route() !== previous)
          clearDraft(sessionStorage, bookingEvent.event.id, identity.guest);
        if (revision === savedValue(accountVersionKey)) {
          for (const item of exact.items) {
            if (item.seats && matchesSeats(bookingEvent.event.id, item, identity.guest))
              clearSeatChoice(bookingEvent.event.id, item.ticket_type_id);
          }
        }
        if (openReceipt) {
          promoValue = '';
          location.hash = '/order/' + data.order.id;
        }
      } catch (err) {
        if (err.code === 'session_changed') {
          if (unchanged()) recovered = null;
          sessionPromise = null;
          if (unchanged()) {
            feedback(errMsg(err));
            location.hash = '/tickets';
          }
          return;
        }
        const inventoryRejected = ['sold_out', 'sales_closed', 'max_per_order_exceeded'].includes(err.code);
        const editable = inventoryRejected || err.status === 413 || [
          'invalid_promo_code', 'promo_code_exhausted', 'promo_code_already_used', 'seat_unavailable',
        ].includes(err.code);
        if (editable) {
          const reason = err.status === 413 ? 'payload_too_large' : err.code;
          // Even off-route, replace the uncertain attempt with an editable basket for its buyer.
          saveDraft(sessionStorage, bookingEvent.event.id, exact, reason);
          if (!unchanged()) {
            if (route() === previous && pageActor?.guest === identity.guest && recovered?.key === exact.key)
              await navigate();
            return;
          }
          const snapshot = inventoryRejected ? await optionalEvent(bookingEvent.event.id) : null;
          if (!unchanged()) return;
          reopenCart(bookingEvent.event.id, exact);
          if (snapshot) menuEvent = snapshot;
          // Each map reconciles its saved seats with current availability when reopened.
          detail();
          feedback(snapshot ? 'Your selection is no longer available. Review the current tickets.'
            : errMsg({ code: reason }));
          return;
        }
        const rejected =
          !fromStorage && ['validation_error', 'not_found', 'unauthenticated'].includes(err.code);
        if (rejected) {
          clearDraft(sessionStorage, bookingEvent.event.id, identity.guest);
          if (unchanged()) recovered = null;
        } else if (unchanged()) {
          recovered = exact;
          detail();
          feedback(
            err.code === 'rate_limited'
              ? errMsg(err)
              : 'Your reservation may already be held. Check its status before booking again.',
          );
          if (err.code !== 'unauthenticated') return;
        }
        throw err;
      }
    } else {
      if (!order?.can_manage || expired(order)) {
        await navigate(true);
        return;
      }
      const actor = pageActor;
      if (!actor || identity.guest !== actor.guest) {
        await navigate(true);
        return;
      }
      paymentChecks = 0;
      try {
        await submitOrderAction({
          shared: localStorage, tab: sessionStorage, locks: navigator.locks, order, action: act,
          send: async () => {
            if (act === 'pay' && decline) {
              const workspace = await import('./workspace.js');
              return workspace.api('orders/' + encodeURIComponent(order.id) + '/pay', {
                method: 'POST', headers: actorHeaders(actor), body: { card_number: '4000000000000002' },
              });
            }
            return post('orders/' + order.id + '/' + act, {}, actor);
          },
        });
      } catch (err) {
        if (err.code === 'unauthenticated') throw err;
        if (unchanged()) {
          await navigate();
          if (currentOrder?.status === 'pending' && !paymentUncertain(order.id))
            feedback(errMsg(err));
        }
        return;
      }
      if (unchanged()) await navigate(true);
    }
  } catch (err) {
    if (unchanged()) {
      if (err.code === 'unauthenticated') showError(err);
      else feedback(errMsg(err));
    }
  } finally {
    inFlight = false;
    main.querySelectorAll('[data-busy]').forEach((b) => {
      b.disabled = false;
      delete b.dataset.busy;
    });
  }
});
// Hash-only links already use browser history within the current document.
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey) return;
  const link = event.target.closest?.('a[href]');
  if (!link || link.hasAttribute('download') ||
      (link.target && link.target !== '_self')) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || url.pathname !== '/' ||
      (url.hash && !url.hash.startsWith('#/'))) return;
  if (url.href !== location.href && !main.inert) {
    history.replaceState({ ...history.state, gatehouseScroll: window.scrollY }, '');
  }
  if (link.getAttribute('href').startsWith('#')) return;
  event.preventDefault();
  if (url.href === location.href) return;
  history.pushState(null, '', url);
  look = readLook();
  applyLook();
  selected = 'All';
  reelPage = 0;
  void navigate(true);
});
document.querySelector('.skip').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
  main.scrollIntoView({ block: 'start' });
});
let restoredHref;
function restoreNavigation(event) {
  const mode = readLook();
  const layoutChanged = mode !== look;
  look = mode;
  if (layoutChanged) applyLook();
  restoredHref = undefined;
  const scrollY = scrollPositions.get(scrollEntry()) ?? event.state?.gatehouseScroll;
  if (route() !== renderedRoute) {
    restoredHref = location.href;
    void navigate(true, Number.isFinite(scrollY) ? scrollY : 0);
  } else if (layoutChanged && route() === '/' && !main.inert) {
    visibleScrollEntry = scrollEntry();
    discover();
    if (Number.isFinite(scrollY)) window.scrollTo(0, scrollY);
  }
}
window.addEventListener('popstate', restoreNavigation);
window.addEventListener('gatehouse-render', () => void navigate(true));
const accountVersionKey = 'gatehouse.account-change';
let seenAccountVersion = savedValue(accountVersionKey);
function clearIdentity() {
  editSelection = null;
  promoValue = '';
  seenAccountVersion = savedValue(accountVersionKey);
  sessionPromise = null;
  currentOrder = null;
  recovered = null;
  pageActor = null;
  const link = document.querySelector('.site-account');
  const signedIn = savedValue('gatehouse.account') === 'signed-in';
  if (link) {
    link.href = signedIn ? '#/account' : '#/login';
    link.textContent = signedIn ? 'Account' : 'Sign in';
  }
}
function syncIdentity() {
  if (savedValue(accountVersionKey) === seenAccountVersion) return;
  clearIdentity();
  // Remove the previous account’s tickets, entry codes and host data immediately.
  main.innerHTML = loading('Loading…');
  void navigate(true);
}
window.addEventListener('gatehouse-account', syncIdentity);
window.addEventListener('storage', (e) => {
  if (e.key === accountVersionKey || e.key === null) syncIdentity();
  if(e.key==='gatehouse.wallet-change' && /^\/(?:tickets|ticket\/|order\/)/.test(route())) void navigate();
  if (currentOrder && e.key === 'gatehouse.payment.' + currentOrder.id && !inFlight) void navigate();
});
window.addEventListener('pageshow', syncIdentity);
document.addEventListener('visibilitychange', () => {
  if(document.hidden) {
    for(const button of main.querySelectorAll('[data-show-codes][aria-expanded="true"]')) {
      button.nextElementSibling?.replaceChildren();button.setAttribute('aria-expanded','false');button.textContent='Show entry codes';
    }
  } else syncIdentity();
});
window.addEventListener('focus', syncIdentity);
const accountLink = document.querySelector('.site-account');
if (accountLink && savedValue('gatehouse.account') === 'signed-in') {
  accountLink.textContent = 'Account';
  accountLink.href = '#/account';
}
window.addEventListener('hashchange', () => {
  // Browsers may report the same traversal through both events.
  if (!restoredHref || restoredHref !== location.href) void navigate(true);
  restoredHref = undefined;
});
void navigate();
