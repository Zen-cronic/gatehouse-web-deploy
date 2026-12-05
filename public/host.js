import {priceBreakdown,hasPriceBreakdown,feeLedger} from './pricing.js';
import {
  h,
  button,
  link,
  field,
  form,
  panel,
  head,
  empty,
  notice,
  when,
  money,
  tag,
  cover,
  row,
  hidden,
  values,
  localId,
  label,
} from './workspace-ui.js';
const previewReceiver = 'http://host.docker.internal:' + (globalThis.location?.port || '4317') + '/local/demo-webhook';
const receiverLabel = (url) =>
  url === previewReceiver ? 'Local test receiver' : 'Connected receiver';
const roleChoices = [
  ['staff', 'Staff'],
  ['owner', 'Owner'],
];
const topics = [
  ['order.paid', 'Booking paid'],
  ['order.refunded', 'Booking refunded'],
  ['ticket.checked_in', 'Guest checked in'],
  ['ticket.transferred', 'Ticket transferred'],
  ['waitlist.promoted', 'Waitlisted guest offered a ticket'],
  ['event.cancelled', 'Event cancelled'],
];
const actions = (...items) => '<div class="desk-actions">' + items.join('') + '</div>';
const check = (name, text, value = 'yes', required = false) =>
  '<label class="desk-check"><input type="checkbox" name="' +
  h(name) +
  '" value="' +
  h(value) +
  '"' +
  (required ? ' required' : '') +
  '>' +
  h(text) +
  '</label>';
const disclosure = (title, body) =>
  '<details class="desk-disclosure"><summary>' + h(title) + '</summary>' + body + '</details>';
const back = (text, url) => '<a class="desk-back" href="' + h(url) + '">' + h(text) + '</a>';
const orgPath = (ctx) => 'orgs/' + localId(ctx.org.id);
const forbid = () => {
  throw Object.assign(new Error(), { code: 'forbidden' });
};
const owners = (ctx) => ctx.role === 'owner';
const finance = (ctx) => owners(ctx) || ctx.org.can_view_ledger || ctx.role === 'lead';
const canHooks = (ctx) => owners(ctx) || ctx.org.can_manage_webhooks || ctx.role === 'lead';
const titleMap = (events) => new Map(events.map((e) => [e.id, e.title]));
const shortened = (o) =>
  String(o.id || '')
    .slice(-6)
    .toUpperCase();
function memberRows(ctx, items) {
  return items
    .map((m) => {
      const person = m.user || m;
      const description =
        (person.email?.endsWith('@gatehouse.invalid')
          ? 'Local preview account'
          : person.email || '') + (person.id === ctx.user?.id ? ' (you)' : '');
      const control = owners(ctx)
        ? disclosure(
            'Change membership for ' + (person.name || person.email),
            form(
              'host-member-role',
              hidden('id', person.id) +
                field('Organization role', 'role', {
                  type: 'select',
                  options: roleChoices,
                  value: m.role,
                }) +
                button('Save role'),
            ) +
              form(
                'host-member-remove',
                hidden('id', person.id) +
                  check(
                    'confirm',
                    'Remove ' + (person.name || person.email) + ' from this organization',
                    'yes',
                    true,
                  ) +
                  button('Remove member', true),
              ),
          )
        : '';
      return (
        '<div class="desk-member">' +
        row(person.name || person.email, description, tag(m.role)) +
        control +
        '</div>'
      );
    })
    .join('');
}
async function members(ctx) {
  const items = await ctx.list(orgPath(ctx) + '/members');
  return (
    head('People', 'Members of ' + ctx.org.name + ' and their organization roles.') +
    (owners(ctx)
      ? disclosure(
          'Add a member',
          form(
            'host-member-add',
            field('Account email', 'email', {
              type: 'email',
              required: true,
              help: 'The person needs an existing Gatehouse account.',
            }) +
              field('Role', 'role', { type: 'select', options: roleChoices }) +
              button('Add member'),
          ),
        )
      : '') +
    panel(
      'Organization members',
      items.length
        ? memberRows(ctx, items)
        : empty('No members to show', 'People with access to this organization appear here.'),
    )
  );
}
async function orders(ctx, parts) {
  const prefix = orgPath(ctx);
  if (!parts[1]) {
    const [orders, events] = await Promise.all([
      ctx.list(prefix + '/orders'),
      ctx.list(prefix + '/events'),
    ]);
    const titles = titleMap(events);
    return (
      head('Orders', 'Reservations and payments for your events.') +
      panel(
        'Booking history',
        orders.length
          ? '<div class="desk-list">' +
              orders
                .map((o) =>
                  row(
                    titles.get(o.event_id) || 'Event booking',
                    'Booking ' + shortened(o) + ' • ' + money(o.total_cents),
                    tag(o.status),
                    ctx.base + '/orders/' + localId(o.id),
                  ),
                )
                .join('') +
              '</div>'
          : empty(
              'No orders yet',
              'Reservations and completed bookings will appear here when someone chooses tickets.',
            ),
      )
    );
  }
  const detail = await ctx.api('orders/' + localId(parts[1]));
  const order = detail.order;
  const tickets = detail.tickets ?? order.tickets ?? [];
  // An account can buy tickets outside the current organization. Verify workspace membership via its event route.
  const { event, ticket_types = [] } = await ctx.api(prefix + '/events/' + localId(order.event_id));
  const names = new Map(ticket_types.map((t) => [t.id, t.name]));
  const eligible = tickets.filter((t) => t.status === 'valid' && t.id);
  const canRefund =
    (owners(ctx) || ctx.org.lead_event_ids?.includes(order.event_id)) &&
    ['paid', 'partially_refunded'].includes(order.status);
  const rows = tickets
    .map((t, i) =>
      row(
        (names.get(t.ticket_type_id) || 'Admission') + ' ' + (i + 1),
        [t.seat ? 'Seat '+t.seat : '', money(t.price_paid_cents ?? t.price_cents)].filter(Boolean).join(' / '),
        tag(t.status),
      ),
    )
    .join('');
  return (
    back('All orders', ctx.base + '/orders') +
    head('Booking ' + shortened(order), event.title) +
    (hasPriceBreakdown({ ...order, tickets })
      ? '<p>Order status: ' + h(label(order.status)) + '</p>' + priceBreakdown({ ...order, tickets })
      : '<div class="desk-metrics"><div><span>Original total</span><strong>' + money(order.total_cents) +
        '</strong></div><div><span>Order status</span><strong>' + h(label(order.status)) + '</strong></div></div>') +
    panel(
      'Tickets',
      rows || empty('No issued tickets', 'A pending booking issues its tickets after payment.'),
    ) +
    (canRefund && eligible.length
      ? panel(
          'Refund tickets',
          form(
            'host-refund',
            hidden('order', order.id) +
              '<p>Selected tickets become void. Their places go to the next people waiting or return to sale.</p>' +
              eligible
                .map((t, i) =>
                  check(
                    'ticket_ids',
                    (names.get(t.ticket_type_id) || 'Admission') +
                      ' ' +
                      (tickets.indexOf(t) + 1) +
                      ' — ' +
                      money(t.price_paid_cents !== undefined ? t.price_paid_cents + (t.tax_cents || 0) : t.price_cents),
                    t.id,
                  ),
                )
                .join('') +
              check('confirm', 'Confirm this refund', 'yes', true) +
              button('Refund selected tickets'),
          ),
        )
      : '')
  );
}
async function ledger(ctx, parts) {
  if (!finance(ctx)) forbid();
  const query = parts[1] ? '&cursor=' + encodeURIComponent(parts[1]) : '';
  const first = await ctx.api(orgPath(ctx) + '/ledger?limit=30' + query);
  if (!Array.isArray(first.items) ||
      !['gross_cents', 'refunded_cents', 'net_cents'].every(key => Number.isSafeInteger(first.summary?.[key])) ||
      !first.items.every(entry => Number.isSafeInteger(entry?.amount_cents)))
    throw Object.assign(new Error(), { code: 'unavailable' });
  const entries = first.items,
    totals = first.summary;
  return (
    head('Ledger', 'Ticket payments and refunds in Canadian dollars.') +
    '<div class="desk-metrics">' +
    [
      ['Gross sales', totals.gross_cents],
      ['Refunds', totals.refunded_cents],
      ['Net sales', totals.net_cents],
    ]
      .map(([title, v]) => '<div><span>' + title + '</span><strong>' + money(v) + '</strong></div>')
      .join('') +
    '</div>' + feeLedger(totals) +
    panel(
      'Transactions',
      entries.length
        ? '<div class="desk-list">' +
            entries
              .map((x) =>
                row(
                  x.type === 'refund' ? 'Ticket refund' : 'Ticket payment',
                  (x.order_id ? 'Booking ' + shortened({ id: x.order_id }) : 'Booking') +
                    ' • ' +
                    when(x.created_at),
                  '<span class="desk-tally">' +
                    (x.type === 'refund' ? '−' : '') +
                    h(money(Math.abs(x.amount_cents))) +
                    '</span>',
                  x.order_id ? ctx.base + '/orders/' + localId(x.order_id) : undefined,
                ),
              )
              .join('') +
            '</div>'
        : empty('No transactions yet', 'Successful payments and refunds appear here.'),
    ) +
    actions(
      parts[1] ? link('Latest transactions', ctx.base + '/ledger', true) : '',
      first.next_cursor
        ? link('Older transactions', ctx.base + '/ledger/' + localId(first.next_cursor), true)
        : '',
    )
  );
}
async function webhooks(ctx, parts) {
  if (!canHooks(ctx)) forbid();
  const prefix = orgPath(ctx) + '/webhooks';
  const hooks = await ctx.list(prefix);
  if (parts[1]) {
    const hook = hooks.find((x) => x.id === parts[1]);
    if (!hook) throw Object.assign(new Error(), { code: 'not_found' });
    if(!owners(ctx)){
      return back('All webhooks',ctx.base+'/webhooks')+head('Webhook settings',receiverLabel(hook.url))+
        panel('Subscribed updates',(hook.events||[]).map(topic=>row(topics.find(([id])=>id===topic)?.[1]||topic,'')).join(''))+
        disclosure('Remove webhook',form('host-hook-remove',hidden('id',hook.id)+check('confirm','Stop deliveries to this receiver','yes',true)+button('Remove webhook',true)));
    }
    const deliveries = await ctx.list(prefix + '/' + localId(hook.id) + '/deliveries');
    return (
      back('All webhooks', ctx.base + '/webhooks') +
      head('Delivery history', receiverLabel(hook.url)) +
      panel(
        'Delivery attempts',
        deliveries.length
          ? '<div class="desk-list">' +
              deliveries
                .map((d) =>
                  row(
                    d.status_code == null
                      ? 'No response'
                      : Number(d.status_code) >= 200 && Number(d.status_code) < 300
                        ? 'Delivered'
                        : 'Delivery failed',
                    when(d.created_at),
                    d.status_code == null
                      ? ''
                      : '<span class="desk-tally">HTTP ' + h(d.status_code) + '</span>',
                  ),
                )
                .join('') +
              '</div>'
          : empty(
              'No delivery attempts yet',
              'An attempt appears after a subscribed event occurs.',
            ),
      ) +
      disclosure(
        'Remove webhook',
        form(
          'host-hook-remove',
          hidden('id', hook.id) +
            check('confirm', 'Stop deliveries to this address', 'yes', true) +
            button('Remove webhook', true),
        ),
      )
    );
  }
  return (
    head('Webhooks', 'Send booking and door updates to a service you control.') +
    panel(
      'Connected services',
      hooks.length
        ? '<div class="desk-list">' +
            hooks
              .map((w) =>
                row(
                  receiverLabel(w.url),
                  (w.events || []).map((e) => topics.find((x) => x[0] === e)?.[1] || e).join(', '),
                  owners(ctx)?'<span>View deliveries</span>':'<span>Manage webhook</span>',
                  ctx.base + '/webhooks/' + localId(w.id),
                ),
              )
              .join('') +
            '</div>'
        : empty('No connected services', 'Add a receiver to see its delivery history here.'),
    ) +
    disclosure(
      'Connect a service',
      form(
        'host-hook-add',
        notice('This preview sends selected updates to its local test receiver.') +
          '<fieldset><legend>Send these updates</legend>' +
          topics.map(([v, t]) => check('events', t, v)).join('') +
          '</fieldset>' +
          button('Connect webhook'),
      ),
    )
  );
}
export async function hostPage(ctx, parts) {
  switch (parts[0]) {
    case 'members':
      return members(ctx);
    case 'orders':
      return orders(ctx, parts);
    case 'ledger':
      return ledger(ctx, parts);
    case 'webhooks':
      return webhooks(ctx, parts);
    default:
      throw Object.assign(new Error(), { code: 'not_found' });
  }
}
const fail = (msg) => {
  throw Object.assign(new Error(), { publicMessage: msg });
};
export async function hostAction(ctx, action, el) {
  const d = values(el),
    fd = new FormData(el),
    path = orgPath(ctx);
  switch (action) {
    case 'host-member-add':
      await ctx.api(path + '/members', {
        method: 'POST',
        body: { email: d.email.trim(), role: d.role },
      });
      return { message: 'Member added.' };
    case 'host-member-role':
      await ctx.api(path + '/members/' + localId(d.id), {
        method: 'PATCH',
        body: { role: d.role },
      });
      return { message: 'Organization role updated.' };
    case 'host-member-remove':
      await ctx.api(path + '/members/' + localId(d.id), { method: 'DELETE' });
      return d.id === ctx.user.id
        ? { go: '#/host', message: 'You left the organization.' }
        : { message: 'Member removed.' };
    case 'host-refund': {
      const ids = fd.getAll('ticket_ids').sort();
      if (!ids.length) fail('Select at least one ticket to refund.');
      const token = 'gatehouse.refund.' + [ctx.user.id, ctx.org.id, d.order, ...ids].join('.');
      const key = sessionStorage.getItem(token) || crypto.randomUUID();
      sessionStorage.setItem(token, key);
      await ctx.api(path + '/orders/' + localId(d.order) + '/refunds', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: { ticket_ids: ids },
      });
      sessionStorage.removeItem(token);
      return { message: 'Refund recorded. The selected tickets are now void.' };
    }
    case 'host-hook-add': {
      const events = fd.getAll('events');
      if (!events.length) fail('Choose at least one update to send.');
      const { webhook } = await ctx.api(path + '/webhooks', {
        method: 'POST',
        body: { url: previewReceiver, events },
      });
      return {
        message: owners(ctx)?'Webhook connected. Delivery attempts will appear here.':'Your webhook is connected.',
        go: ctx.base + '/webhooks/' + localId(webhook.id),
      };
    }
    case 'host-hook-remove':
      await ctx.api(path + '/webhooks/' + localId(d.id), { method: 'DELETE' });
      return { message: 'Webhook removed.', go: ctx.base + '/webhooks' };
    default:
      fail('This action is unavailable.');
  }
}
