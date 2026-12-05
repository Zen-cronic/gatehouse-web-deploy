import { itemPages } from './public/pagination.js';
import http from 'node:http';
import {
  accountView, confirmationLimit, createBooking, isHolder, orderView, pickFields, reservationLimit,
  ticketSummary, walletTicketSummary, failure as apiError,
} from './bridge.mjs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SessionStore, browserSessions, namedSession, sessionTag, clearCookie, cookie, requireBrowser, origin,
} from './server-session.mjs';
import {
  apiRequest,
  demoWebhook,
  readBody,
  readAction,
  checkOrderWrite,
  acceptsJSON,
  transport, teamUpdates,
  jsonUpstream,
} from './local-api.mjs';
import { demoHandler } from './demo-workspace.mjs';
import { rehearsalEvents } from './catalog-discovery.mjs';
export { origin };
const publicDir = fileURLToPath(new URL('./public', import.meta.url));
const assets = new Map(
  Object.entries({
    '/': 'index.html',
    '/booking.js': 'booking.js',
    '/app.js': 'app.js',
    '/art.js': 'art.js',
    '/catalog.js': 'catalog.js',
    '/style.css': 'style.css',
    '/covers.css': 'covers.css',
    ...Object.fromEntries(
      ['record', 'press', 'film', 'paper'].map((name) => [
        '/posters/' + name + '.webp',
        'posters/' + name + '.webp',
      ]),
    ),
    '/fonts/archivo.woff2': 'fonts/archivo.woff2',
    '/fonts/atkinson.ttf': 'fonts/atkinson.ttf',
  }),
);
const types = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  webp: 'image/webp',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  avif: 'image/avif',
  mp4: 'video/mp4',
};
const eventView = (e) =>
  pickFields(e, [
    'id', 'org_id', 'team_id', 'title', 'description', 'starts_at', 'ends_at', 'timezone', 'status', 'cover_url', 'tax_rate_bps',
  ]);
const typeView = (t) =>
  pickFields(t, ['id', 'name', 'price_cents', 'fee_cents', 'seated', 'quantity', 'max_per_order', 'remaining', 'sales_start', 'sales_end']);
async function list(upstream, path, transform, token) {
  const all = [];
  for await (const items of itemPages(query => upstream(path, { token, query })))
    all.push(...items.map(transform));
  return all;
}
function orderResponse(orderFields, rows, user) {
  const order = orderView(orderFields);
  const tickets = [];
  const buyer = user?.id && user.id === orderFields.user_id;
  order.can_manage = Boolean(buyer);
  const receipt = [];
  for (const ticket of rows) {
    const held = isHolder(ticket, user?.email);
    if (Object.hasOwn(ticket, 'seat') || Object.hasOwn(ticket, 'transfer_count')) {
      const summary = { ...ticketSummary(ticket), is_holder: held };
      if (buyer) receipt.push(summary);
      if (buyer || held) tickets.push(summary);
    } else if (held) {
      // Pre-transfer API receipts returned only these holder status fields.
      tickets.push(pickFields(ticket, ['event_id', 'ticket_type_id', 'status', 'price_cents', 'order_id']));
    }
  }
  // Checkout uses is_holder for admission counts. Both buyer receipt shapes
  // include transferred tickets for recipient details and recorded refunds.
  if (receipt.length) order.tickets = receipt;
  return { order, tickets };
}
async function local(req, res, path, sessions, upstream, identities) {
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (get && path === '/local/account') {
    const account = namedSession(sessions, req);
    if (!account) return { user: null };
    const { user } = await upstream('/me', { token: account.data.token });
    const view = accountView(user);
    sessions.rememberUser(account, view);
    return { user: view };
  }
  if (post && path === '/local/session') {
    requireBrowser(req);
    const options = await readAction(req, confirmationLimit, ['restart', 'expectExisting', 'expectKind']);
    const { restart = false, expectExisting = false } = options;
    if (typeof restart !== 'boolean' || typeof expectExisting !== 'boolean')
      throw apiError(400, 'validation_error');
    return identities.start(req, res, options);
  }
  if (get && path === '/local/events')
    return { events: rehearsalEvents(sessions).discoverable(await list(upstream, '/events', eventView)) };
  const event = path.match(/^\/local\/events\/([\w-]+)(\/orders)?$/);
  if (event && !event[2] && get) {
    const result = await upstream('/events/' + event[1]);
    return { event: eventView(result.event), tickets: result.ticket_types.map(typeView) };
  }
  const booking = event?.[2] && post;
  const identity = await identities.resolve(req, { checkNamed: Boolean(booking) });
  const token = identity?.data.token;
  if (!token) throw apiError(401, 'unauthenticated');
  if (booking) {
    await upstream('/events/' + event[1]);
    const input = await readAction(req, reservationLimit, ['key', 'items', 'guest', 'promo_code']);
    if (req.url !== path) throw apiError(400, 'validation_error');
    return { order: await createBooking(event[1], token, input, upstream, sessionTag(identity)) };
  }
  if (get && path === '/local/wallet') {
    const [tickets, orders] = await Promise.all([
      list(upstream, '/me/tickets', walletTicketSummary, token),
      list(upstream, '/me/orders', order => orderView(order, walletTicketSummary), token),
    ]);
    return { tickets, orders };
  }
  const order = path.match(/^\/local\/orders\/([\w-]+)(?:\/(pay|cancel))?$/);
  if (order && ((!order[2] && get) || (post && order[2]))) {
    const opts = { token, method: req.method };
    let user = identity.user;
    if (order[2]) {
      try {
        await readAction(req, confirmationLimit, []);
        if (req.url !== path) throw apiError(400, 'validation_error');
      } catch (err) {
        await checkOrderWrite(upstream, token, '/orders/' + order[1] + '/' + order[2]);
        throw err;
      }
    }
    if (order[2] === 'pay') {
      if (!user) user = accountView((await upstream('/me', { token })).user);
      opts.body = { card_number: '4242'.repeat(4) };
    }
    const result = await upstream('/orders/' + order[1] + (order[2] ? '/' + order[2] : ''), opts);
    const { tickets: nestedTickets, ...orderFields } = result.order ?? {};
    const tickets = result.tickets ?? nestedTickets ?? [];
    if (!user && (tickets.length || (get && orderFields.status === 'pending')))
      user = accountView((await upstream('/me', { token })).user);
    return orderResponse(orderFields, tickets, user);
  }
  throw apiError(404, 'not_found');
}
async function asset(req, res, path, assetRoot) {
  const name = assets.get(path) ?? path.slice(1);
  const type = types[name.split('.').pop()];
  if (
    req.method !== 'GET' ||
    typeof type !== 'string' ||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(name)
  ) {
    throw apiError(404, 'not_found');
  }
  const file = resolve(assetRoot, name);
  try {
    // Disallow symlink aliases, even when a nested directory is the link.
    if ((await realpath(file)) !== file || !(await stat(file)).isFile())
      throw apiError(404, 'not_found');
    const contents = await readFile(file);
    res.setHeader('Content-Type', type);
    res.end(contents);
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err.code)) throw apiError(404, 'not_found');
    throw err;
  }
}
export function createHandler({ sessions, fetcher = fetch, assetRoot = publicDir }) {
  const send = transport(fetcher);
  const upstream = jsonUpstream(send);
  const updateTeam = teamUpdates(send);
  const identities = browserSessions(sessions, upstream);
  const workspace = demoHandler(sessions, upstream);
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      // A stateless acknowledgement for the fixed Docker callback. It cannot
      // access browser sessions, register subscriptions, or invoke the API.
      if (
        req.method === 'POST' &&
        req.headers.host === new URL(demoWebhook).host &&
        req.url === new URL(demoWebhook).pathname &&
        req.headers.origin === undefined
      ) {
        await readBody(req, 1024 * 1024);
        res.statusCode = 204;
        return res.end();
      }
      if (req.headers.host !== new URL(origin).host) throw apiError(403, 'forbidden');
      // Match the raw origin-form target before any WHATWG dot-segment normalization.
      const [path] = req.url.split('?', 1);
      if (
        !path.startsWith('/') ||
        path.startsWith('//') ||
        path.includes('\\') ||
        req.url.includes('#')
      ) {
        throw apiError(404, 'not_found');
      }
      // Clear the old path-scoped bearer on arrival, including when the
      // browser does not send that cookie with the landing page itself.
      if (path === '/' || cookie(req, 'gatehouse_guest') !== undefined)
        clearCookie(res, 'gatehouse_guest');
      if (path.startsWith('/local/')) {
        // Incoming ServerResponse carries req. The in-memory HTTP adapter uses a Writable.
        res.req ??= req;
        if ((req.method !== 'GET' || req.headers.origin !== undefined) && req.headers.origin !== origin)
          throw apiError(403, 'forbidden');
        if (path.startsWith('/local/api/')) {
          await apiRequest(
            req,
            res,
            path.slice('/local/api'.length),
            req.url.slice(path.length),
            sessions,
            send,
            identities.resolve,
            updateTeam,
          );
          return;
        }
        let data;
        if (path === '/local/demo-workspace' && req.method === 'POST') {
          requireBrowser(req);
          if (!acceptsJSON(req.headers['content-type']))
            throw apiError(400, 'unsupported_media_type');
          namedSession(sessions, req);
          if (req.headers['x-gatehouse-expect-user'] !== undefined)
            await identities.resolve(req);
          data = await workspace(req, res);
        } else {
          data = await local(req, res, path, sessions, upstream, identities);
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
        return;
      }
      await asset(req, res, path, assetRoot);
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      res.statusCode = error.status || 503;
      const code = error.status ? error.code : 'unavailable';
      const official =
        req.url.startsWith('/local/api/') || req.url.split('?')[0] === '/local/demo-workspace';
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({ error: official ? { code, message: code.replaceAll('_', ' ') } : code }),
      );
    }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sessions = new SessionStore(
    fileURLToPath(new URL('./.private/sessions.sqlite', import.meta.url)),
  );
  const server = http.createServer(createHandler({ sessions }));
  server.listen(Number(new URL(origin).port), '127.0.0.1', () => console.log('Gatehouse is open at ' + origin));
}
