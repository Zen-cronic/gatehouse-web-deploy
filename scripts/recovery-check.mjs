import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright'
);
const browser = await chromium.launch(
  process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {},
);
const base = 'http://127.0.0.1:18480';
const future = '2030-12-10T18:00:00Z';
const events = ['a', 'b'].map((id, i) => ({
  id,
  title: i ? 'Another event' : 'First event',
  description: 'A gathering.',
  timezone: 'America/Toronto',
  starts_at: future,
  status: 'published',
}));
const type = {
  id: 'admit',
  name: 'General admission',
  price_cents: 1800,
  remaining: 4,
  max_per_order: 4,
};
const fixed = Date.parse('2026-12-05T19:00:00Z');
const order = {
  id: 'order',
  event_id: 'a',
  status: 'pending',
  can_manage: true,
  total_cents: 1800,
  items: [{ ticket_type_id: 'admit', quantity: 1 }],
  expires_at: new Date(fixed + 5000).toISOString(),
};
const json = (route, value, status = 200) => {
  if (value.order?.status === 'paid' && !value.tickets) value = {...value, tickets: [{order_id:value.order.id,event_id:value.order.event_id,ticket_type_id:'admit',status:'valid'}]};
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
};
async function fixture(handler) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.clock.install({ time: new Date(fixed) });
  await page.route('**/local/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(7);
    if (await handler(route, path)) return;
    if (path === 'events') return json(route, { events });
    if (path === 'events/a' || path === 'events/b')
      return json(route, { event: events[path.endsWith('/a') ? 0 : 1], tickets: [type] });
    if (path === 'session') return json(route, { guest: 'fixture-guest' });
    if (path === 'orders/order') return json(route, { order, tickets: [] });
    throw new Error('Unexpected fixture operation ' + path);
  });
  return page;
}
const saw = (p, name) => p.getByRole('heading', { name, exact: true }).waitFor({ timeout: 5000 });
const clicked = (p, name) => p.getByRole('button', { name, exact: true }).click();
async function eventPage(p) {
  await p.goto(base + '/#/event/a');
  await saw(p, 'First event');
}
const ok = (name) => console.log('PASS ' + name);
try {
  let release, entered;
  const enteredSession = new Promise((r) => {
    entered = r;
  });
  let created = 0;
  let p = await fixture(async (r, path) => {
    if (path === 'session') {
      entered();
      await new Promise((resolve) => {
        release = resolve;
      });
      await json(r, { guest: 'fixture-guest' });
      return true;
    }
    if (path.endsWith('/orders')) {
      created++;
      await json(r, { order });
      return true;
    }
  });
  await eventPage(p);
  await clicked(p, 'Reserve tickets');
  await enteredSession;
  await p.evaluate(() => {
    location.hash = '/event/b';
  });
  await saw(p, 'Another event');
  release();
  await p.waitForTimeout(110);
  assert.equal(created, 0);
  await p.close();
  ok('changing event during session creation sends zero reservations');
  let attempts = [];
  p = await fixture(async (r, path) => {
    if (path === 'events/a/orders') {
      attempts.push(r.request().postDataJSON());
      if (attempts.length === 1) await r.abort('failed');
      else await json(r, { order });
      return true;
    }
  });
  await eventPage(p);
  await clicked(p, 'Reserve tickets');
  await p.getByRole('button', { name: 'Check my reservation' }).waitFor();
  await p.reload();
  await saw(p, 'First event');
  await clicked(p, 'Check my reservation');
  await saw(p, 'Confirm your booking');
  assert.deepEqual(attempts[0], attempts[1]);
  await p.close();
  ok('lost reservation response and reload retain the original buyer choice and key');
  let paid = false,
    payCalls = 0;
  p = await fixture(async (r, path) => {
    if (path === 'orders/order/pay') {
      payCalls++;
      paid = true;
      await r.abort('failed');
      return true;
    }
    if (path === 'orders/order') {
      await json(r, { order: { ...order, status: paid ? 'paid' : 'pending' } });
      return true;
    }
  });
  await p.goto(base + '/#/order/order');
  await saw(p, 'Confirm your booking');
  await clicked(p, 'Confirm test payment');
  await saw(p, 'Your tickets are ready');
  assert.equal(payCalls, 1);
  await p.close();
  ok('lost payment response reconciles a paid receipt after one payment');
  for (const layout of ['poster', 'calendar']) {
    let paymentAttempts = 0;
    p = await fixture(async (r, path) => {
      if (path === 'orders/order/pay') {
        paymentAttempts++;
        if (paymentAttempts === 1) await json(r, { error: 'rate_limited' }, 429);
        else await json(r, { order: { ...order, status: 'paid' } });
        return true;
      }
      if (path === 'orders/order') {
        await json(r, { order: { ...order, status: paymentAttempts === 2 ? 'paid' : 'pending' } });
        return true;
      }
    });
    await p.goto(base + '/?look=' + layout + '#/order/order');
    await saw(p, 'Confirm your booking');
    await clicked(p, 'Confirm test payment');
    await p.getByText('There have been too many requests. Wait a moment and try again.').waitFor();
    assert.ok(await p.getByRole('button', { name: 'Cancel reservation' }).isEnabled());
    await clicked(p, 'Confirm test payment');
    await saw(p, 'Your tickets are ready');
    assert.equal(paymentAttempts, 2);
    await p.close();
    ok(layout + ' can retry a definitively rate-limited payment');
  }
  p = await fixture(async (r, path) => {
    if (path === 'wallet') {
      await json(r, { error: 'unavailable' }, 503);
      return true;
    }
  });
  await p.goto(base + '/?look=poster#/');
  await saw(p, 'Discover events');
  await p.locator('nav [data-nav="tickets"]').click();
  await saw(p, 'Couldn’t open this page');
  assert.equal(await p.title(), 'Couldn’t open this page | Gatehouse');
  assert.equal(await p.locator(':focus').getAttribute('id'), 'content');
  await p.close();
  ok('failed navigation focuses the error heading region and updates the document title');

  p = await fixture(async () => false);
  await eventPage(p);
  await p.evaluate(() => {
    window.originalPoster = document.querySelector('.detail > .poster');
  });
  await clicked(p, 'Add one General admission ticket');
  assert.equal(
    await p.evaluate(() => window.originalPoster === document.querySelector('.detail > .poster')),
    true,
  );
  assert.equal(await p.locator(':focus').getAttribute('data-qty'), '1');
  assert.match(await p.locator('[role="status"].total').innerText(), /\$36/);
  await p.close();
  ok('adjusting quantity retains the artwork and focus while announcing the updated total');
  let sessions = 0,
    orders = 0;
  p = await fixture(async (r, path) => {
    if (path === 'session') {
      sessions++;
      await json(r, { guest: 'fixture-guest' });
      return true;
    }
    if (path === 'events/a/orders') {
      orders++;
      await (orders === 1 ? json(r, { error: 'unauthenticated' }, 401) : json(r, { order }));
      return true;
    }
  });
  await eventPage(p);
  await clicked(p, 'Reserve tickets');
  await saw(p, 'Your session has expired');
  await clicked(p, 'Start new session');
  await saw(p, 'First event');
  await clicked(p, 'Reserve tickets');
  await saw(p, 'Confirm your booking');
  assert.equal(sessions, 2);
  assert.equal(orders, 2);
  await p.close();
  ok('expired session requires explicit restart and performs a new session request');
  let createAfterClose = 0;
  p = await fixture(async (r, path) => {
    if (path === 'events/a') {
      await json(r, {
        event: events[0],
        tickets: [{ ...type, sales_end: new Date(fixed + 3000).toISOString() }],
      });
      return true;
    }
    if (path === 'events/a/orders') {
      createAfterClose++;
      await json(r, { order });
      return true;
    }
  });
  await eventPage(p);
  await p.clock.fastForward(4000);
  await p.getByText(/Sales closed/).waitFor();
  assert.equal(await p.locator('[data-action=reserve]').isDisabled(), true);
  assert.equal(createAfterClose, 0);
  await p.close();
  ok('open event stops selling when its sales deadline passes');
  let reads = 0,
    latePayments = 0;
  p = await fixture(async (r, path) => {
    if (path === 'orders/order') {
      reads++;
      await json(r, { order: { ...order, status: reads === 1 ? 'pending' : 'expired' } });
      return true;
    }
    if (path === 'orders/order/pay') {
      latePayments++;
      await json(r, { order });
      return true;
    }
  });
  await p.goto(base + '/#/order/order');
  await saw(p, 'Confirm your booking');
  await p.clock.fastForward(6000);
  await saw(p, 'Reservation expired');
  assert.equal(latePayments, 0);
  await p.close();
  ok('open checkout reads the expired order and sends zero late payments');
  p = await fixture(async (r, path) => {
    if (path === 'orders/order') {
      await json(r, { order: { ...order, items: [{ quantity: '2' }] } });
      return true;
    }
  });
  await p.goto(base + '/#/order/order');
  await saw(p, 'Couldn’t open this page');
  await p.close();
  ok('malformed quantities show a controlled recovery state');
  p = await fixture(async () => false);
  await eventPage(p);
  await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  assert.equal(new URL(p.url()).hash, '#/event/a');
  assert.equal(await p.locator(':focus').getAttribute('id'), 'content');
  await saw(p, 'First event');
  await p.close();
  ok('skip link focuses the main content and preserves the event URL');
  let sent = [];
  p = await fixture(async (r, path) => {
    if (path === 'events/a/orders') {
      sent.push(r.request().postDataJSON());
      if (sent.length === 1) await r.abort('failed');
      else if (sent.length === 2) await json(r, { error: 'rate_limited' }, 429);
      else await json(r, { order });
      return true;
    }
  });
  await eventPage(p);
  await clicked(p, 'Reserve tickets');
  await clicked(p, 'Check my reservation');
  await p.getByText(/too many requests/).waitFor();
  await p.reload();
  await clicked(p, 'Check my reservation');
  await saw(p, 'Confirm your booking');
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[1], sent[2]);
  await p.close();
  ok('rate limiting during recovery retains the same attempt');

  let acceptA, enteredA;
  const deferredA = new Promise((resolve) => {
    enteredA = resolve;
  });
  let bChoice;
  p = await fixture(async (r, path) => {
    if (path === 'events/a/orders') {
      enteredA();
      await new Promise((resolve) => {
        acceptA = resolve;
      });
      await json(r, { error: 'sold_out' }, 409);
      return true;
    }
    if (path === 'events/b/orders') {
      bChoice = r.request().postDataJSON();
      await json(r, { order });
      return true;
    }
  });
  await eventPage(p);
  await p.evaluate(() => {
    sessionStorage.setItem(
      'gatehouse.reservation.b',
      JSON.stringify({
        guest: 'fixture-guest',
        key: 'existing-b',
        items: [{ ticket_type_id: 'admit', quantity: 2 }],
      }),
    );
  });
  await clicked(p, 'Reserve tickets');
  await deferredA;
  await p.evaluate(() => {
    location.hash = '/event/b';
  });
  await saw(p, 'Another event');
  acceptA();
  await p.waitForTimeout(100);
  await clicked(p, 'Check my reservation');
  await saw(p, 'Confirm your booking');
  assert.equal(bChoice.key, 'existing-b');
  assert.equal(bChoice.items[0].quantity, 2);
  await p.close();
  ok('late rejection leaves the other event’s saved attempt intact');

  let salesRequests = 0;
  p = await fixture(async (r, path) => {
    if (path === 'events/a') {
      await json(r, {
        event: events[0],
        tickets: [{ ...type, sales_end: new Date(fixed + 3000).toISOString() }],
      });
      return true;
    }
    if (path === 'events/a/orders') {
      salesRequests++;
      await r.abort('failed');
      return true;
    }
    if (path === 'wallet') {
      await json(r, { tickets: [], orders: [] });
      return true;
    }
  });
  await eventPage(p);
  await clicked(p, 'Reserve tickets');
  await p.getByRole('button', { name: 'Check my reservation' }).waitFor();
  await p.clock.fastForward(4000);
  await clicked(p, 'Check my reservation');
  await saw(p, 'My tickets');
  assert.equal(salesRequests, 1);
  await p.close();
  ok('recovery after sales close opens the wallet with zero new creates');

  let delayed = false,
    statusReads = 0,
    payments = 0;
  p = await fixture(async (r, path) => {
    if (path === 'orders/order/pay') {
      payments++;
      delayed = true;
      await r.abort('failed');
      return true;
    }
    if (path === 'orders/order') {
      if (delayed) statusReads++;
      await json(r, {
        order: { ...order, expires_at: future, status: statusReads >= 2 ? 'paid' : 'pending' },
      });
      return true;
    }
  });
  await p.goto(base + '/#/order/order');
  await saw(p, 'Confirm your booking');
  await clicked(p, 'Confirm test payment');
  await saw(p, 'Checking your payment');
  assert.equal(await p.getByRole('button', { name: 'Confirm test payment' }).count(), 0);
  await clicked(p, 'Check payment status');
  await saw(p, 'Your tickets are ready');
  assert.equal(payments, 1);
  await p.close();
  ok('pending reconciliation exposes a status read and resolves to paid with one payment');

  let finishPay, startPay;
  const dispatched = new Promise((resolve) => {
    startPay = resolve;
  });
  let settled = false,
    once = 0;
  p = await fixture(async (r, path) => {
    if (path === 'orders/order/pay') {
      once++;
      startPay();
      await new Promise((resolve) => {
        finishPay = resolve;
      });
      settled = true;
      await json(r, { order: { ...order, status: 'paid' } });
      return true;
    }
    if (path === 'orders/order') {
      await json(r, { order: { ...order, status: settled ? 'paid' : 'pending' } });
      return true;
    }
  });
  await p.goto(base + '/#/order/order');
  await saw(p, 'Confirm your booking');
  await clicked(p, 'Confirm test payment');
  await dispatched;
  await p.clock.fastForward(6000);
  finishPay();
  await saw(p, 'Your tickets are ready');
  assert.equal(once, 1);
  await p.close();
  ok('payment dispatched before hold expiry can finish after the deadline');

  p = await fixture(async (r, path) => {
    if (path === 'events/a') {
      await json(r, {
        event: events[0],
        tickets: [
          { ...type, price_cents: 0, sales_end: new Date(fixed + 2500).toISOString() },
          { ...type, id: 'other', sales_end: new Date(fixed + 6000).toISOString() },
        ],
      });
      return true;
    }
  });
  await p.goto(base + '/?look=poster#/');
  await saw(p, 'Discover events');
  assert.equal(await p.locator('.feature-price').innerText(), 'From Free');
  await p.clock.fastForward(3000);
  assert.equal(await p.locator('.feature-price').innerText(), '$18');
  await p.clock.fastForward(4000);
  assert.equal(await p.locator('.feature-price').innerText(), 'Tickets unavailable');
  await p.close();
  ok('discovery prices update at each sales deadline without refreshing');

  p = await fixture(async (r, path) => {
    if (path === 'events/a') {
      await json(r, { error: 'unavailable' }, 503);
      return true;
    }
    if (path === 'wallet') {
      await json(r, {
        tickets: [{ order_id: 'order', event_id: 'a', ticket_type_id: 'admit', status: 'valid' }],
        orders: [],
      });
      return true;
    }
    if (path === 'orders/order') {
      await json(r, { order: { ...order, status: 'paid' } });
      return true;
    }
  });
  await p.goto(base + '/#/tickets');
  await saw(p, 'My tickets');
  await p.getByText('1 × Admission').waitFor();
  await p.goto(base + '/#/order/order');
  await saw(p, 'Your tickets are ready');
  assert.equal(await p.getByRole('button', { name: 'Confirm test payment' }).count(), 0);
  await p.close();
  ok('owned tickets and payment receipts survive unavailable event metadata');
  const pair = await browser.newContext();
  let guest = 'first',
    attemptsForNewBuyer = 0,
    dropped = false,
    needsRestart = false;
  await pair.route('**/local/**', async (r) => {
    const path = new URL(r.request().url()).pathname.slice(7);
    if (path === 'session') {
      const options = r.request().postDataJSON();
      if (needsRestart && !options.restart) return json(r, { error: 'unauthenticated' }, 401);
      if (options.restart) {
        guest = 'second';
        needsRestart = false;
      }
      return json(r, { guest });
    }
    if (path === 'events/a') return json(r, { event: events[0], tickets: [type] });
    if (path === 'events/a/orders') {
      const body = r.request().postDataJSON();
      if (body.guest !== guest) return json(r, { error: 'session_changed' }, 409);
      if (guest === 'second') attemptsForNewBuyer++;
      if (!dropped) {
        dropped = true;
        return r.abort('failed');
      }
      return json(r, { order });
    }
    if (path === 'wallet') return json(r, { tickets: [], orders: [] });
    if (path === 'orders/order') return json(r, { order: { ...order, expires_at: future } });
    throw Error('Unexpected two-tab fixture operation ' + path);
  });
  const tabA = await pair.newPage();
  await eventPage(tabA);
  await clicked(tabA, 'Reserve tickets');
  await tabA.getByRole('button', { name: 'Check my reservation' }).waitFor();
  needsRestart = true;
  const tabB = await pair.newPage();
  await tabB.goto(base + '/#/tickets');
  await saw(tabB, 'Your session has expired');
  await clicked(tabB, 'Start new session');
  await saw(tabB, 'My tickets');
  await clicked(tabA, 'Check my reservation');
  await saw(tabA, 'My tickets');
  assert.equal(attemptsForNewBuyer, 0);
  await eventPage(tabA);
  await clicked(tabA, 'Reserve tickets');
  await saw(tabA, 'Confirm your booking');
  assert.equal(attemptsForNewBuyer, 1);
  await pair.close();
  ok(
    'two tabs isolate the earlier guest draft and allow a deliberate fresh booking for the new guest',
  );
  let remaining = 2,
    booked = [];
  p = await fixture(async (r, path) => {
    if (path === 'events/a') {
      await json(r, { event: events[0], tickets: [{ ...type, remaining }] });
      return true;
    }
    if (path === 'events/a/orders') {
      booked.push(r.request().postDataJSON());
      if (booked.length === 1) await r.abort('failed');
      else if (booked.length === 2) {
        remaining = 1;
        await json(r, { error: 'sold_out' }, 409);
      } else await json(r, { order });
      return true;
    }
  });
  await eventPage(p);
  await clicked(p, 'Add one General admission ticket');
  await clicked(p, 'Reserve tickets');
  await clicked(p, 'Check my reservation');
  await p.getByText('Your selection is no longer available. Review the current tickets.').waitFor();
  assert.equal(await p.locator('output').innerText(), '1');
  await clicked(p, 'Reserve tickets');
  await saw(p, 'Confirm your booking');
  assert.deepEqual(booked[0], booked[1]);
  assert.notEqual(booked[1].key, booked[2].key);
  assert.equal(booked[2].items[0].quantity, 1);
  await p.close();
  ok('definitive inventory rejection unlocks the selection and requotes the one remaining ticket');
  {
    let dropped = 0,
      completed = false;
    p = await fixture(async (r, path) => {
      if (path === 'orders/order/pay') {
        dropped++;
        if (dropped === 1) await r.abort('failed');
        else {
          completed = true;
          await json(r, { order: { ...order, status: 'paid' } });
        }
        return true;
      }
      if (path === 'orders/order') {
        await json(r, {
          order: { ...order, expires_at: future, status: completed ? 'paid' : 'pending' },
        });
        return true;
      }
    });
    await p.goto(base + '/#/order/order');
    await saw(p, 'Confirm your booking');
    await clicked(p, 'Confirm test payment');
    await saw(p, 'Checking your payment');
    await clicked(p, 'Check payment status');
    await saw(p, 'Checking your payment');
    assert.equal(await p.getByRole('button', { name: 'Confirm test payment' }).count(), 0);
    assert.equal(dropped, 1);
    await p.close();
    ok('a pending status read keeps an ambiguous payment read-only');

    const firstTier = {
      ...type,
      id: 'early',
      name: 'Early admission',
      sales_end: new Date(fixed + 3000).toISOString(),
    };
    p = await fixture(async (r, path) => {
      if (path === 'events/a') {
        await json(r, { event: events[0], tickets: [firstTier, type] });
        return true;
      }
      if (path === 'events/a/orders') {
        await r.abort('failed');
        return true;
      }
      if (path === 'wallet') {
        await json(r, { orders: [], tickets: [] });
        return true;
      }
    });
    await eventPage(p);
    await clicked(p, 'Reserve tickets');
    await p.getByRole('button', { name: 'Check my reservation' }).waitFor();
    await p.clock.fastForward(4000);
    await clicked(p, 'Check my reservation');
    await saw(p, 'My tickets');
    await p.goto(base + '/#/event/a');
    await saw(p, 'First event');
    assert.ok(
      await p.getByRole('button', { name: 'Add one General admission ticket' }).isEnabled(),
    );
    assert.equal(await p.getByRole('button', { name: 'Check my reservation' }).count(), 0);
    await p.close();
    ok(
      'a closed-tier attempt releases the selection after the wallet check so other tiers can be chosen',
    );

    p = await fixture(async (r, path) => {
      if (path === 'events') {
        await json(r, { events: [{ ...events[0], title: 'Side A, Side B' }, events[1]] });
        return true;
      }
      if (path === 'events/a') {
        await json(r, { event: { ...events[0], title: 'Side A, Side B' }, tickets: [type] });
        return true;
      }
      if (path === 'events/b') {
        await json(r, { error: 'unavailable' }, 503);
        return true;
      }
    });
    await p.goto(base + '/?look=poster#/');
    await saw(p, 'Side A, Side B');
    assert.ok(await p.getByText('Another event', { exact: true }).count());
    assert.equal(await p.locator('img[src="/posters/record.webp"]').count(), 0);
    assert.equal(await p.getByText('Dufferin Listening Room', { exact: true }).count(), 0);
    await p.getByText('Check availability', { exact: true }).waitFor();
    await p.close();
    ok(
      'an unrelated same-title event receives no commissioned art or venue and a failed sibling does not hide available events',
    );

    p = await fixture(async (r, path) => {
      if (path === 'events/a') {
        await json(r, {
          event: {
            ...events[0],
            starts_at: new Date(fixed - 1000),
            ends_at: new Date(fixed + 2500),
          },
          tickets: [type],
        });
        return true;
      }
    });
    await p.goto(base + '/?look=poster#/');
    await saw(p, 'First event');
    await p.clock.fastForward(3500);
    await saw(p, 'Another event');
    assert.equal(await p.getByRole('heading', { name: 'First event' }).count(), 0);
    await p.close();
    ok('an ended event is removed from discovery across its end-time boundary');
  }
} finally {
  await browser.close();
}
