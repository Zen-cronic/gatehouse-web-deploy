import { itemPages } from './public/pagination.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  accountView, checkBookingBody, checkSeatLabels, confirmationLimit, failure, isHolder, pickFields,
  reservationLimit, ticketSummary,
} from './bridge.mjs';
import { AUTH, DEMO, VISITOR, clearCookie, requireBrowser } from './server-session.mjs';

export { AUTH, DEMO, VISITOR };
// Dedicated Docker Desktop callback. The demo listener only discards deliveries.
import { port } from './server-session.mjs';
export const demoWebhook = 'http://host.docker.internal:' + port + '/local/demo-webhook';
// Setting: GATEHOUSE_API is the address of the Gatehouse API.
const api = new URL(process.env.GATEHOUSE_API || 'http://127.0.0.1:8080/api');
if (!['http:', 'https:'].includes(api.protocol) || api.username || api.password || api.search || api.hash)
  throw new Error('GATEHOUSE_API must be a plain http or https address');
const backend = api.href.replace(/\/+$/, '');
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
export const acceptsJSON = type => typeof type === 'string' && jsonType.test(type.trim());
const rules = [
  ['GET', '/health'],
  ['POST', '/auth/register', '/auth/login', '/auth/logout'],
  ['GET', '/me', '/me/orders', '/me/tickets'],
  ['GET POST', '/orgs/:id/events/:id/promo-codes'],
  ['PATCH', '/orgs/:id/events/:id/promo-codes/:id'],
  ['GET', '/events/:id/ticket-types/:id/seats', '/tickets/:id'],
  ['POST', '/tickets/:id/transfer'],
  [
    'GET POST',
    '/orgs',
    '/orgs/:id/members',
    '/orgs/:id/events',
    '/orgs/:id/teams',
    '/orgs/:id/teams/:id/members',
    '/orgs/:id/webhooks',
  ],
  [
    'GET',
    '/orgs/:id',
    '/orgs/:id/orders',
    '/orgs/:id/ledger',
    '/orgs/:id/webhooks/:id/deliveries',
    '/events',
    '/events/:id',
    '/events/:id/cover',
    '/orders/:id',
    '/events/:id/ticket-types/:id/waitlist/me',
    '/orgs/:id/events/:id/attendees',
    '/orgs/:id/events/:id/attendees.csv',
  ],
  ['PATCH DELETE', '/orgs/:id/members/:id', '/orgs/:id/teams/:id'],
  ['DELETE', '/orgs/:id/teams/:id/members/:id', '/orgs/:id/webhooks/:id'],
  ['GET PATCH', '/orgs/:id/events/:id'],
  [
    'POST',
    '/orgs/:id/events/:id/publish',
    '/orgs/:id/events/:id/cancel',
    '/orgs/:id/events/:id/ticket-types',
    '/orgs/:id/events/:id/check-in',
    '/orgs/:id/events/:id/attendees/import',
    '/orgs/:id/orders/:id/refunds',
    '/events/:id/orders',
    '/orders/:id/pay',
    '/orders/:id/cancel',
  ],
  ['PATCH', '/orgs/:id/events/:id/ticket-types/:id'],
  ['POST DELETE', '/events/:id/ticket-types/:id/waitlist'],
  ['PUT', '/orgs/:id/events/:id/cover'],
];
const routes = rules.flatMap(([methods, ...paths]) =>
  paths.map((path) => ({
    methods: methods.split(' '),
    template: path,
    pattern: new RegExp(
      '^' + path.replaceAll('.', '\\.').replaceAll(':id', '[A-Za-z0-9_~-][A-Za-z0-9_.~-]*') + '$',
    ),
  })),
);
export function routeFor(method, path) {
  return routes.find((r) => r.methods.includes(method) && r.pattern.test(path))?.template;
}
export async function readBody(req, maxBytes) {
  const length = req.headers['content-length'];
  const transfer = req.headers['transfer-encoding'];
  // Node may discard duplicates when building headers. Reject ambiguous entity
  // metadata even when its normalized value happens to look valid.
  for (const name of ['content-type', 'content-length', 'content-encoding', 'transfer-encoding']) {
    if (req.headersDistinct?.[name]?.length > 1) throw failure(400, 'validation_error');
  }
  if ((length !== undefined && (typeof length !== 'string' || !/^\d+$/.test(length))) ||
      (transfer !== undefined && (transfer !== 'chunked' || length !== undefined)))
    throw failure(400, 'validation_error');
  if (Number(length) > maxBytes) throw failure(413, 'payload_too_large');
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')
    throw failure(400, 'unsupported_media_type');
  let size = 0;
  const chunks = [];
  // Leave the socket open long enough to deliver the 413 on chunked uploads.
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxBytes) {
        req.resume();
        throw failure(413, 'payload_too_large');
      }
      chunks.push(chunk);
    }
  } catch (err) {
    if (err.status === 413) throw err;
    throw failure(400, 'validation_error');
  }
  if (req.complete === false || (length !== undefined && Number(length) !== size) ||
      (size && req.httpVersionMajor === 1 && length === undefined && transfer === undefined))
    throw failure(400, 'validation_error');
  return Buffer.concat(chunks);
}
export function parseJSON(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), preserveFractionalNumber);
  } catch {
    throw failure(400, 'validation_error');
  }
}
// JSON parsing can round a fractional quantity to an integer. Keep that value
// invalid before reserializing a reservation for upstream.
const integerFields = new Set(['quantity', 'tax_rate_bps', 'fee_cents', 'discount_value', 'max_redemptions']);
function preserveFractionalNumber(key, value, context) {
  if (!integerFields.has(key) || !Number.isInteger(value) || !context?.source) return value;
  const [, whole, fraction = '', exponent = '0'] = /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(context.source);
  const point = Math.max(0, whole.length + Number(exponent));
  return /^0*$/.test((whole + fraction).slice(point)) ? value : NaN;
}
function jsonObject(bytes, type, fields) {
  if ((bytes.length || type !== undefined) && !acceptsJSON(type))
    throw failure(400, 'unsupported_media_type');
  const value = bytes.length ? parseJSON(bytes) : {};
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      (fields && Object.keys(value).some(k => !fields.includes(k))))
    throw failure(400, 'validation_error');
  return value;
}
export async function readAction(req, limit, fields) {
  return jsonObject(await readBody(req, limit), req.headers['content-type'], fields);
}
// The upstream order guard checks the caller, resource and buyer before JSON.
// Preserve that ordering when this adapter has to reject input locally. These
// reads can establish access without sending an invalid write for validation.
export async function checkOrderWrite(upstream, token, path) {
  if (!token) throw failure(401, 'unauthenticated');
  const { user } = await upstream('/me', { token });
  if (path.startsWith('/events/')) {
    await upstream(path.slice(0, -'/orders'.length));
    return;
  }
  const { order } = await upstream(path.slice(0, path.lastIndexOf('/')), { token });
  if (!user?.id || !order?.user_id) throw failure(502, 'unavailable');
  if (order.user_id !== user.id) throw failure(403, 'forbidden');
}
// All callers, including the server-owned fixture builder, use this same method/path boundary.
export function transport(fetcher) {
  return async (method, path, { token, query = '', body, type, key } = {}) => {
    if (!routeFor(method, path) || (query && !query.startsWith('?')))
      throw failure(404, 'not_found');
    const response = await fetcher(backend + path + query, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(type ? { 'Content-Type': type } : {}),
        ...(key !== undefined ? { 'Idempotency-Key': key } : {}),
      },
      body,
    });
    if (response.redirected || (response.status >= 300 && response.status < 400))
      throw failure(502, 'unavailable');
    return response;
  };
}
export function jsonUpstream(send) {
  return async (path, { method = 'GET', token, body, key, query } = {}) => {
    const response = await send(method, path, {
      token,
      key,
      query,
      body: body === undefined ? undefined : JSON.stringify(body),
      type: body === undefined ? undefined : 'application/json',
    });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) throw failure(response.status, data?.error?.code || 'request_failed');
    return data;
  };
}

const promoList = '/orgs/:id/events/:id/promo-codes';
const promoItem = promoList + '/:id';
const seatMap = '/events/:id/ticket-types/:id/seats';
const ticketDetail = '/tickets/:id';
const transfer = '/tickets/:id/transfer';
const typeItem = '/orgs/:id/events/:id/ticket-types/:id';
const eventFields = ['title', 'description', 'timezone', 'starts_at_local', 'ends_at_local', 'team_id', 'tax_rate_bps'];
const typeFields = ['name', 'price_cents', 'quantity', 'max_per_order', 'sales_start', 'sales_end', 'fee_cents'];
const promoEdits = ['max_redemptions', 'ends_at', 'active'];
const promoFields = ['code', 'discount_type', 'discount_value', 'ticket_type_ids', 'starts_at', ...promoEdits];
const formFields = new Map([
  ['/orgs/:id/events', eventFields], ['/orgs/:id/events/:id', eventFields],
  ['/orgs/:id/events/:id/ticket-types', [...typeFields, 'seats']],
  [typeItem, typeFields],
  [promoList, promoFields], [promoItem, promoEdits], [transfer, ['to_email']],
  ['/orders/:id/cancel', []], ['/auth/logout', []], ['/orders/:id/pay', ['card_number']],
  ['/events/:id/orders', ['items', 'promo_code']],
]);
function validateBForm(route, body) {
  const invalid = () => failure(400, 'validation_error');
  for (const [field, max] of [['tax_rate_bps', 2500], ['fee_cents', 100_000_000]]) {
    if (Object.hasOwn(body, field) && (!Number.isSafeInteger(body[field]) || body[field] < 0 || body[field] > max))
      throw invalid();
  }
  if (Object.hasOwn(body, 'seats')) {
    if (Object.hasOwn(body, 'quantity')) throw invalid();
    checkSeatLabels(body.seats);
  }
  if (route === transfer && (typeof body.to_email !== 'string' || !body.to_email.trim())) throw invalid();
  if (route === promoList) {
    if (typeof body.code !== 'string' || !/^[A-Za-z0-9-]{4,32}$/.test(body.code) ||
        !['percent', 'amount'].includes(body.discount_type) || !Number.isSafeInteger(body.discount_value) ||
        body.discount_value < 1 || (body.discount_type === 'percent' && body.discount_value > 100)) throw invalid();
    if (Object.hasOwn(body, 'ticket_type_ids') && (!Array.isArray(body.ticket_type_ids) ||
        body.ticket_type_ids.some(id => typeof id !== 'string' || !id))) throw invalid();
  }
  if (route === promoItem || route === promoList) {
    if ((Object.hasOwn(body, 'active') && typeof body.active !== 'boolean') ||
        (body.max_redemptions != null && (!Number.isSafeInteger(body.max_redemptions) || body.max_redemptions < 1)))
      throw invalid();
  }
}

async function readApiAction(req, options, route) {
  const isImport = route.endsWith('/attendees/import');
  const isCover = route.endsWith('/cover');
  const isConfirmation = route === '/orders/:id/pay' || route === '/orders/:id/cancel';
  // Multipart framing is in addition to the upstream per-file size limit.
  const max = isCover ? 5 * 1024 * 1024 + 65536 : isImport ? reservationLimit + 65536
    : isConfirmation ? confirmationLimit : reservationLimit;
  const bytes = await readBody(req, max);
  const type = req.headers['content-type'];
  if (isCover || isImport) {
    if (bytes.length && !/^multipart\/form-data\s*;/i.test(type || ''))
      throw failure(400, 'unsupported_media_type');
    if (bytes.length) Object.assign(options, { type, body: bytes });
    return;
  }

  const fields = formFields.get(route);
  const checked = jsonObject(bytes, type, fields);
  if (fields) validateBForm(route, checked);
  if (route === '/events/:id/orders') {
    if (typeof options.key !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(options.key) ||
        req.headersDistinct?.['idempotency-key']?.length > 1)
      throw failure(400, 'validation_error');
    checkBookingBody(checked);
  }
  if (route === '/orders/:id/pay' &&
      (typeof checked.card_number !== 'string' || !/^\d{16}$/.test(checked.card_number)))
    throw failure(400, 'invalid_card');
  if (route === '/orgs/:id/webhooks' && req.method === 'POST' && checked.url !== demoWebhook)
    throw failure(400, 'validation_error');
  if (bytes.length) {
    options.type = 'application/json';
    // Forward the exact object checked for callback destinations. Preserve the
    // original JSON bytes on other routes for the upstream domain validators.
    options.body = route === '/orgs/:id/webhooks' ? JSON.stringify(checked) : bytes;
  }
}

// The official order detail is authorized by the service for either the buyer
// or a covered host. A buyer's order history also contains transferred tickets.
function projectBuyerTickets(tickets, email) {
  return tickets.map(ticket => {
    if (isHolder(ticket, email)) return ticket;
    const { code, ...receipt } = ticket;
    return receipt;
  });
}
async function officialOrderRead(route, data, account) {
  const project = (order, email) => Array.isArray(order.tickets)
    ? { ...order, tickets: projectBuyerTickets(order.tickets, email) } : order;
  if (route === '/me/orders') {
    if (!data.items.some(order => order.tickets?.length)) return data;
    const user = await account();
    return { ...data, items: data.items.map(order => project(order, user.email)) };
  }
  if (!data.tickets?.length && !data.order?.tickets?.length) return data;
  const user = await account();
  if (route === '/orders/:id' && data.order?.user_id && data.order.user_id !== user.id)
    return data; // A successful non-buyer detail read requires event-scoped host access upstream.
  return { ...data, order: project(data.order, user.email),
    ...(data.tickets && { tickets: projectBuyerTickets(data.tickets, user.email) }) };
}

// Reproduce resource visibility before reporting a locally rejected write.
// Promo codes have a scoped list but no detail GET, so follow its cursors.
async function checkFormAccess(upstream, token, route, path) {
  const options = { token };
  const segments = path.split('/');
  const id = segments.at(-1);
  if (route === transfer) {
    await upstream(segments.slice(0, -1).join('/'), options);
  } else if (route === promoItem) {
    const collection = segments.slice(0, -1).join('/');
    for await (const items of itemPages(query => upstream(collection, { token, query }))) {
      if (items.some(promo => promo.id === id)) return;
    }
    throw failure(404, 'not_found');
  } else if (route === promoList || route === '/orgs/:id/events') {
    await upstream(path, options);
  } else {
    const event = await upstream(segments.slice(0, 5).join('/'), options);
    if (route === typeItem && !event.ticket_types.some(type => type.id === id))
      throw failure(404, 'not_found');
  }
}

// Serialize overlapping team edits through this preview. Check the rendered values
// again here because the two browsers can both finish their own reads before either writes.
export function teamUpdates(send) {
  const writing = new Set();
  const upstream = jsonUpstream(send);
  async function find(path, token, id) {
    for await (const rows of itemPages(query => upstream(path, { token, query }))) {
      const row = rows.find(item => item.id === id);
      if (row) return row;
    }
    throw failure(404, 'not_found');
  }
  return async (path, options, baseline) => {
    if (baseline !== undefined || writing.has(path)) {
      if (!options.token) throw failure(401, 'unauthenticated');
      const org = await find('/orgs', options.token, path.split('/')[2]);
      if (org.role !== 'owner') throw failure(403, 'forbidden');
    }
    if (writing.has(path)) throw failure(409, 'team_edit_conflict');
    writing.add(path);
    try {
      if (baseline !== undefined) {
        let original;
        try {
          original = JSON.parse(decodeURIComponent(baseline));
        } catch {
          throw failure(400, 'validation_error');
        }
        if (!original || typeof original !== 'object' || Array.isArray(original) ||
            !Object.keys(original).length || Object.keys(original).some(k => !['name','parent_team_id'].includes(k)))
          throw failure(400, 'validation_error');
        const collection = path.slice(0, path.lastIndexOf('/'));
        const id = path.slice(collection.length + 1);
        const team = await find(collection, options.token, id);
        if (Object.entries(original).some(([field, value]) => (team[field] ?? null) !== value))
          throw failure(409, 'team_edit_conflict');
      }
      return await send('PATCH', path, options);
    } finally {
      writing.delete(path);
    }
  };
}

export async function apiRequest(req, res, path, query, sessions, send, resolveIdentity, updateTeam) {
  const route = routeFor(req.method, path);
  if (!route) throw failure(404, 'not_found');
  const signIn = route === '/auth/login' || route === '/auth/register';
  const signOut = route === '/auth/logout';
  if (signIn || signOut) requireBrowser(req);
  const publicRead = req.method === 'GET' &&
    ['/events', '/events/:id', '/events/:id/cover', seatMap, '/health'].includes(route);
  const identity = publicRead || signIn ? undefined : await resolveIdentity(req, { checkGuest: !signOut });
  if (!identity && ['/me/tickets', '/events/:id/orders', promoList, promoItem, ticketDetail, transfer].includes(route))
    throw failure(401, 'unauthenticated');
  const options = { query, token: identity?.data.token, key: req.headers['idempotency-key'] };
  try {
    if (req.method !== 'GET') await readApiAction(req, options, route);
  } catch (err) {
    if (err.status === 400 || err.status === 413) {
      if (!signIn && !identity) throw failure(401, 'unauthenticated');
      if (['/events/:id/orders', '/orders/:id/pay', '/orders/:id/cancel'].includes(route)) {
        await checkOrderWrite(jsonUpstream(send), identity.data.token, path);
      } else if (route === transfer || (route.startsWith('/orgs/:id/events') && formFields.has(route))) {
        await checkFormAccess(jsonUpstream(send), identity.data.token, route, path);
      } else if (identity?.name === AUTH) {
        await jsonUpstream(send)('/me', { token: identity.data.token });
      }
    }
    throw err;
  }
  const response = route === '/orgs/:id/teams/:id' && req.method === 'PATCH'
    ? await updateTeam(path, options, req.headers['x-gatehouse-original-team'])
    : await send(req.method, path, options);
  res.statusCode = response.status;
  const retry = response.headers.get('retry-after');
  if (retry) res.setHeader('Retry-After', retry);
  if (signOut && (response.ok || response.status === 401)) {
    if (identity?.name === VISITOR) {
      // A later explicit browser-session request can recover issued tickets.
      // Ordinary protected requests remain signed out until then.
      sessions.signOutGuest(identity);
    } else sessions.revoke(identity);
    sessions.revoke(sessions.get(req, DEMO));
    clearCookie(res, AUTH);
    clearCookie(res, DEMO);
    res.statusCode = 204;
    return res.end();
  }
  if (response.status === 204) return res.end();
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    res.setHeader('Content-Type', 'application/json');
    if (signIn) {
      const data = await response.json();
      if (!response.ok) return res.end(JSON.stringify({ error: data.error }));
      if (typeof data.token !== 'string' || !data.token)
        throw failure(502, 'unavailable');
      const user = accountView(data.user);
      const auth = sessions.get(req, AUTH);
      sessions.issue(res, AUTH, { token: data.token, userId: user.id });
      sessions.revoke(auth);
      return res.end(JSON.stringify({ user }));
    }
    if (route === '/orgs/:id/webhooks' && req.method === 'POST' && response.ok) {
      const { webhook } = await response.json();
      return res.end(JSON.stringify({ webhook, secret: null }));
    }
    if (response.ok && route === seatMap) {
      const { items, next_cursor } = await response.json();
      return res.end(JSON.stringify({ items: items.map(seat => pickFields(seat, ['label', 'status'])), next_cursor }));
    }
    if (response.ok && [promoList, promoItem].includes(route)) {
      const record = promo => pickFields(promo, [...promoFields, 'id', 'event_id', 'redemptions', 'created_at']);
      const data = await response.json();
      return res.end(JSON.stringify(req.method === 'GET'
        ? { items: data.items.map(record), next_cursor: data.next_cursor }
        : { promo_code: record(data.promo_code) }));
    }
    if (response.ok && route === transfer) {
      // The acknowledgement goes to the previous holder. Reveal the new code only on a fresh holder read.
      const { ticket } = await response.json();
      return res.end(JSON.stringify({ ticket: ticketSummary(ticket) }));
    }
    const account = async () => identity?.user ?? identity?.data.user ??
      accountView((await jsonUpstream(send)('/me', { token: options.token })).user);
    if (response.ok && route === ticketDetail) {
      const { ticket } = await response.json();
      if (!isHolder(ticket, (await account()).email)) throw failure(404, 'not_found');
      return res.end(JSON.stringify({ ticket: { ...ticketSummary(ticket), ...pickFields(ticket, ['code', 'checked_in_at', 'holder_name', 'created_at']) } }));
    }
    if (response.ok && route === '/me/tickets') {
      const data = await response.json();
      if (data.items.length) {
        const { email } = await account();
        data.items = data.items.filter(ticket => isHolder(ticket, email));
      }
      return res.end(JSON.stringify(data));
    }
    if (response.ok && ['/me/orders', '/orders/:id', '/orders/:id/pay', '/events/:id/orders'].includes(route))
      return res.end(JSON.stringify(await officialOrderRead(route, await response.json(), account)));
  } else if (
    response.ok &&
    req.method === 'GET' &&
    route.endsWith('/attendees.csv') &&
    type === 'text/csv'
  ) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="attendees.csv"');
  } else if (
    response.ok &&
    req.method === 'GET' &&
    route === '/events/:id/cover' &&
    ['image/jpeg', 'image/png'].includes(type)
  ) {
    res.setHeader('Content-Type', type);
  } else {
    throw failure(502, 'unavailable');
  }
  if (!response.body) return res.end();
  await pipeline(Readable.fromWeb(response.body), res);
}
