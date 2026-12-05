import { button, field, form, head, link, localId, notice, panel, row, tag, values, when } from './workspace-ui.js';

// The workspace creates a fresh ctx on each render. Carry the reviewed address
// across that one render only, and bind it to the holder and transfer count.
const messages = {
  ticket_void: 'This ticket is void.',
  ticket_checked_in: 'This ticket has already been checked in.',
  transfer_closed: 'Transfers are closed for this event.',
  transfer_limit_reached: 'This ticket has already been transferred three times.',
};
const unavailable = 'This ticket is unavailable to this account. Open My tickets to see the tickets you hold.';
const expired = 'Your session has ended. Sign in to open your tickets.';
const uncertain = 'The transfer could not be confirmed. Check who holds the ticket before trying again.';
const wallet = () => link('My tickets', '#/tickets', true);
const page = (body) => '<section class="desk-gateway narrow">' + body + '</section>';
const address = (email) => String(email || '').trim().toLowerCase();

export function transferLink(ticket) {
  return ticket?.id ? link('Ticket details', '#/ticket/' + localId(ticket.id), true) : '';
}

function accessChange(err) {
  if (err.status === 401 || err.code === 'unauthenticated') return { go: '#/login', message: expired };
  if ([403, 404].includes(err.status) || ['not_found', 'forbidden', 'session_changed'].includes(err.code))
    return { go: '#/orders', message: unavailable };
}

function matches(review, ticket) {
  return review && review.id === ticket.id && address(review.holder) === address(ticket.holder_email)
    && review.count === (ticket.transfer_count ?? 0);
}

function closedReason(ticket) {
  if (ticket.status === 'void') return messages.ticket_void;
  if (ticket.status === 'checked_in') return messages.ticket_checked_in;
  if (ticket.status !== 'valid') return 'This ticket cannot be transferred.';
  if (ticket.transfer_count >= 3) return messages.transfer_limit_reached;
}

async function readTicket(ctx, id) {
  const { ticket } = await ctx.api('tickets/' + localId(id));
  if (ticket?.id !== id || !ticket.holder_email) throw new Error('Incomplete ticket details');
  return ticket;
}

export async function transferPage(ctx, ticketId, review) {
  delete ctx.transfer;
  let ticket;
  try {
    ticket = await readTicket(ctx, ticketId);
  } catch (err) {
    const change = accessChange(err);
    if (!change) throw err;
    return page(head('Ticket unavailable', change.message) +
      (change.go === '#/login' ? link('Sign in', change.go) : wallet()));
  }

  let event, ticketTypes;
  try {
    ({ event, ticket_types: ticketTypes } = await ctx.api('events/' + localId(ticket.event_id)));
  } catch (err) {
    // A cancelled or unpublished event may no longer have a public detail page.
    if (err.status !== 404) throw err;
  }
  const type = ticketTypes?.find((item) => item.id === ticket.ticket_type_id);
  const closed = closedReason(ticket) ||
    (event?.status === 'published' && Date.parse(event.starts_at) > Date.now() ? '' : messages.transfer_closed);
  const details = row(type?.name || 'Admission', ticket.seat ? 'Seat ' + ticket.seat : 'General admission', tag(ticket.status)) +
    row('Current holder', ticket.holder_email);
  let controls;
  if (closed) controls = notice(closed);
  else {
    const state = { id: ticket.id, holder: ticket.holder_email, count: ticket.transfer_count ?? 0, startsAt: event.starts_at };
    const reviewed = matches(review, ticket) ? review : null;
    if (reviewed && !reviewed.editing) {
      state.recipient = review.recipient;
      controls = panel('Confirm transfer',
        row('Send to', state.recipient) +
        '<p>Your entry code stops working as soon as you transfer this ticket.</p>' +
        form('transfer-confirm', button('Confirm transfer')) +
        form('transfer-edit', button('Change recipient', true)));
    } else {
      controls = panel('Transfer ticket', form('transfer-review',
        field('Recipient email', 'to_email', { required: true, type: 'email', autocomplete: 'off', value: reviewed?.recipient,
          help: state.count === 2 ? 'This is the last transfer available for this ticket.' : '' }) +
        button('Review transfer')));
    }
    ctx.transfer = state;
  }
  return page(head(event?.title || 'Ticket details', event?.starts_at ? when(event.starts_at, event.timezone) : '') +
    details + controls + wallet());
}

export async function transferAction(ctx, action, formEl) {
  const state = ctx?.transfer;
  if (!state) return { message: 'Open the current ticket details to continue.' };
  if (Date.parse(state.startsAt) <= Date.now()) return { message: messages.transfer_closed };
  if (action === 'transfer-review' && !state.recipient) {
    const recipient = String(values(formEl).to_email || '').trim();
    if (!/^[^\s@]+@[^\s@]+$/u.test(recipient) || address(recipient) === address(state.holder))
      throw Object.assign(new Error('Invalid recipient'), { publicMessage: 'Enter a valid email different from the current holder’s email.' });
    ctx.nextReview = { ...state, recipient };
    return {};
  }
  if (action === 'transfer-edit' && state.recipient) {
    ctx.nextReview = { ...state, editing: true };
    delete ctx.transfer;
    return {};
  }
  if (action !== 'transfer-confirm' || !state.recipient) return { message: 'Review the recipient before confirming.' };

  // Consume this confirmation before awaiting. Separate tabs are still resolved
  // by the holder-only POST, including transfers racing a check-in or refund.
  delete ctx.transfer;
  try {
    const ticket = await readTicket(ctx, state.id);
    if (!matches(state, ticket)) return { message: 'This ticket changed. Review its current details before transferring it.' };
    const reason = closedReason(ticket);
    if (reason) return { message: reason };
    const { ticket: updated } = await ctx.api('tickets/' + localId(state.id) + '/transfer', {
      method: 'POST', body: { to_email: state.recipient },
    });
    if (updated?.id !== state.id || address(updated.holder_email) !== address(state.recipient) ||
        updated.transfer_count !== state.count + 1) return { message: uncertain };
  } catch (err) {
    const change = accessChange(err);
    if (change) return change;
    if (messages[err.code]) return { message: messages[err.code] };
    if (err.status === 400) return { message: 'Check the recipient’s email and review the transfer again.' };
    return { message: uncertain };
  }
  // The response may include the recipient's replacement code. Only return a receipt.
  return { go: '#/orders', message: 'Ticket transferred to ' + state.recipient + '.' };
}
