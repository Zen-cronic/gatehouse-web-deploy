import { button, empty, field, form, h, head, hidden, link, localId, money, panel, row, tag, when } from './workspace-ui.js';

function invalid(publicMessage) {
  throw Object.assign(new Error(publicMessage), { publicMessage });
}

const codePattern = /^[A-Za-z0-9-]{4,32}$/;

// Spread into a new order attempt before saving its idempotency key and body.
// A retry takes the saved attempt, including its original code or its absence.
export function buyerOrderPromo(value) {
  if (value == null) return {};
  if (typeof value !== 'string') invalid('Enter one promo code per order.');
  const code = value.trim();
  if (!code) return {};
  if (!codePattern.test(code)) invalid('Enter a code with 4 to 32 letters, digits or hyphens.');
  return { promo_code: code.toUpperCase() };
}

export function buyerPromoField(draft) {
  return '<label class="desk-field"><span>Promo code (optional)</span>' +
    '<input type="text" name="promo_code" autocomplete="off" autocapitalize="characters" spellcheck="false"' +
    ' minlength="4" maxlength="32" pattern="[A-Za-z0-9&#92;-]{4,32}" value="' +
    h(draft?.promo_code) + '"' + (draft?.key ? ' readonly' : '') + '></label>';
}

function requireHost(ctx) {
  if (!['owner', 'staff'].includes(ctx.role)) throw Object.assign(new Error(), { code: 'forbidden' });
}

function segment(id) {
  if (typeof id !== 'string' || !id.length || id === '.' || id === '..')
    throw Object.assign(new Error(), { code: 'not_found' });
  return localId(id);
}

const eventsPath = ctx => 'orgs/' + segment(ctx.org.id) + '/events';

const activeField = active => field('Status', 'active', {
  type: 'select', value: String(active), options: [['true', 'Active'], ['false', 'Inactive']],
});
const capField = value => field('Redemption limit', 'max_redemptions', {
  type: 'number', min: 1, step: 1, value, help: 'Leave blank for unlimited use.',
});
const timeField = (title, name, value) => field(title + ' (UTC)', name, { type: 'datetime-local', step: 'any', value });

function createForm(eventId, types) {
  const typeChoices = types.map(type =>
    '<label class="desk-check"><input type="checkbox" name="ticket_type_ids" value="' +
    h(type.id) + '">' + h(type.name) + '</label>').join('');
  return '<details class="desk-disclosure"><summary>Create promo code</summary>' +
    form('promo-create',
      hidden('event_id', eventId) +
      field('Code', 'code', { required: true, minlength: 4, maxlength: 32, help: 'Use letters, digits or hyphens.' }) +
      field('Discount type', 'discount_type', { type: 'select', options: [
        ['percent', 'Percentage'], ['amount', 'Fixed amount (cents)'],
      ] }) +
      field('Discount per ticket', 'discount_value', { type: 'number', required: true, step: 1, min: 1,
        help: 'Enter a whole percentage from 1 to 100, or an amount in cents.' }) +
      (types.length ? '<fieldset><legend>Eligible ticket types</legend><p>Leave all unchecked to include every ticket type.</p>' +
        typeChoices + '</fieldset>' : '') +
      capField('') + timeField('Starts', 'starts_at', '') + timeField('Ends', 'ends_at', '') +
      activeField(true) + button('Create code')) + '</details>';
}

function codeRow(eventId, promo, names) {
  const discount = promo.discount_type === 'percent' ? promo.discount_value + '%' : money(promo.discount_value);
  const eligible = promo.ticket_type_ids?.length
    ? promo.ticket_type_ids.map(id => names.get(id) || 'Unavailable ticket type').join(', ')
    : 'All ticket types';
  const used = promo.redemptions;
  const usage = promo.max_redemptions == null
    ? used + (used === 1 ? ' redemption' : ' redemptions')
    : used + ' of ' + promo.max_redemptions + ' redeemed';
  const terms = [discount + ' off per ticket', eligible, usage];
  if (promo.starts_at) terms.push('Starts ' + when(promo.starts_at, 'UTC') + ' UTC');
  if (promo.ends_at) terms.push('Ends ' + when(promo.ends_at, 'UTC') + ' UTC');
  const end = promo.ends_at ? new Date(promo.ends_at).toISOString().slice(0, -1) : '';
  return '<div class="desk-member">' + row(promo.code, terms.join(' • '), tag(promo.active ? 'Active' : 'Inactive')) +
    '<details class="desk-disclosure"><summary>Edit ' + h(promo.code) + '</summary>' +
    form('promo-edit', hidden('event_id', eventId) + hidden('promo_id', promo.id) +
      hidden('original_max_redemptions', promo.max_redemptions) + capField(promo.max_redemptions) +
      hidden('original_ends_at', end) + timeField('Ends', 'ends_at', end) +
      hidden('original_active', promo.active) + activeField(promo.active) + button('Save changes')) +
    '</details></div>';
}

// The workspace dispatches the event's Promo codes tab here.
export async function promoPage(ctx, section) {
  requireHost(ctx);
  const [area, eventId, view] = section;
  if (area !== 'events' || section.length !== 3 || view !== 'promos')
    throw Object.assign(new Error(), { code: 'not_found' });
  const path = eventsPath(ctx) + '/' + segment(eventId);
  const { event, ticket_types: types } = await ctx.api(path);
  const codes = await ctx.list(path + '/promo-codes');
  const names = new Map(types.map(type => [type.id, type.name]));
  return head('Promo codes', event.title, link('Event details', ctx.base + '/events/' + segment(eventId), true)) +
    createForm(eventId, types) + panel('Event codes', codes.length
      ? codes.map(promo => codeRow(eventId, promo, names)).join('')
      : empty('No promo codes yet', 'Create a code to offer a discount on this event.'));
}

function integer(value, message) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) invalid(message);
  return Number(value);
}

function timestamp(value) {
  if (!value) return null;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(value))
    invalid('Enter a valid UTC date and time.');
  const time = new Date(value + 'Z');
  if (!Number.isFinite(time.getTime()) || !time.toISOString().startsWith(value)) invalid('Enter a valid UTC date and time.');
  return time.toISOString();
}

function activeValue(value) {
  if (!['true', 'false'].includes(value)) invalid('Choose a status.');
  return value === 'true';
}

const limit = value => value ? integer(value, 'Enter a redemption limit of at least 1.') : null;

function createBody(data) {
  const code = buyerOrderPromo(data.get('code')).promo_code;
  if (!code) invalid('Enter a promo code.');
  const discount_type = data.get('discount_type');
  const discount_value = integer(data.get('discount_value'), 'Enter a positive whole discount.');
  if (!['amount', 'percent'].includes(discount_type)) invalid('Choose a discount type.');
  if (discount_type === 'percent' && discount_value > 100) invalid('Enter a percentage from 1 to 100.');
  const starts_at = timestamp(data.get('starts_at'));
  const ends_at = timestamp(data.get('ends_at'));
  if (starts_at && ends_at && starts_at >= ends_at) invalid('The end must be after the start.');
  const ticket_type_ids = data.getAll('ticket_type_ids');
  return {
    code, discount_type, discount_value,
    ...(ticket_type_ids.length && { ticket_type_ids }),
    ...(data.get('max_redemptions') && { max_redemptions: limit(data.get('max_redemptions')) }),
    ...(starts_at && { starts_at }), ...(ends_at && { ends_at }),
    ...(data.has('active') && { active: activeValue(data.get('active')) }),
  };
}

// PATCH only changed controls. Two editors changing different settings retain both edits.
function editBody(data) {
  const body = {};
  for (const [name, read] of [['max_redemptions', limit], ['ends_at', timestamp], ['active', activeValue]]) {
    if (!data.has(name)) continue;
    const value = read(data.get(name));
    const original = 'original_' + name;
    if (!data.has(original) || read(data.get(original)) !== value) body[name] = value;
  }
  return body;
}

export async function promoAction(ctx, action, formEl) {
  requireHost(ctx);
  const data = new FormData(formEl);
  const path = eventsPath(ctx) + '/' + segment(data.get('event_id')) + '/promo-codes';
  try {
    if (action === 'promo-create') {
      await ctx.api(path, { method: 'POST', body: createBody(data) });
      return { message: 'Promo code created.' };
    }
    if (action === 'promo-edit') {
      const target = path + '/' + segment(data.get('promo_id'));
      const body = editBody(data);
      if (!Object.keys(body).length) return { message: 'No changes to save.' };
      await ctx.api(target, { method: 'PATCH', body });
      return { message: 'Promo code updated.' };
    }
    invalid('This action is unavailable.');
  } catch (error) {
    if (error.code === 'promo_code_taken') error.publicMessage = 'This event already has that code. Choose another.';
    if (error.code === 'max_redemptions_below_used') error.publicMessage = 'The limit must cover redemptions already used. Refresh the list for the latest count.';
    throw error;
  }
}
