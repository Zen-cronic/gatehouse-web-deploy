import assert from 'node:assert/strict';

export async function checkSalesRegressions(
  page,
  { go, heading, click, event, type, order },
) {
  const current = (id) => ({ ...event, id, title: 'Screening ' + id });
  const feeOnly = {
    ...type,
    id: 'floor',
    name: 'Floor',
    seated: false,
    price_cents: 0,
  };
  const respond = (route, json, status = 200) =>
    route.fulfill({ json, status });
  const { promise: begun, resolve: start } = Promise.withResolvers();
  const { promise: pending, resolve: release } = Promise.withResolvers();
  let second;
  for (const id of ['early', 'late']) {
    await page.route('**/local/events/' + id, (r) =>
      respond(r, { event: current(id), tickets: [feeOnly] }),
    );
    await page.route('**/local/events/' + id + '/orders', async (r) => {
      if (id === 'early') {
        start();
        await pending;
      } else second = r.request().postDataJSON();
      return respond(r, { order }, 201);
    });
  }
  await go('/event/early');
  await heading(page, 'Screening early');
  assert.match(
    await page.locator('.quantity small').first().textContent(),
    /2.26/,
  );
  await page.getByLabel('Promo code (optional)').fill('EARLY25');
  await click(page, 'Reserve tickets');
  await begun;
  await go('/event/late');
  await heading(page, 'Screening late');
  await page.getByLabel('Promo code (optional)').fill('LATE25');
  const finished = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/local/events/early/orders',
  );
  release();
  await finished;
  await page.waitForFunction(
    () => !document.querySelector('button[data-action=reserve]')?.disabled,
  );
  await click(page, 'Reserve tickets');
  await heading(page, 'Booking receipt');
  assert.equal(second.promo_code, 'LATE25');

  const seated = ['balcony', 'mezzanine'].map((id) => ({
    ...type,
    id,
    name: id,
  }));
  const show = current('double');
  let changed = false;
  await page.route('**/local/events/double', (r) =>
    respond(r, { event: show, tickets: seated }),
  );
  await page.route('**/local/api/events/double', (r) =>
    respond(r, { event: show, ticket_types: seated }),
  );
  await page.route('**/local/api/events/double/ticket-types/*/seats*', (r) => {
    const first = r.request().url().includes('/balcony/');
    return respond(r, {
      items: [{ label: 'A2', status: first && changed ? 'sold' : 'available' }],
    });
  });
  await page.route('**/local/events/double/orders', (r) => {
    changed = true;
    return respond(r, { error: 'seat_unavailable' }, 409);
  });
  await go('/event/double');
  for (const tier of seated) {
    await heading(page, show.title);
    await page
      .locator('.quantity')
      .filter({ has: page.getByText(tier.name, { exact: true }) })
      .locator('[data-seat-link]')
      .click();
    await heading(page, 'Choose seats');
    await page.getByLabel('A2', { exact: true }).check();
    await click(page, 'Use selected seats');
  }
  await heading(page, show.title);
  await click(page, 'Reserve tickets');
  await page
    .getByText('A selected seat is no longer available.', { exact: false })
    .waitFor();
  for (const tier of seated) {
    await heading(page, show.title);
    await page
      .locator('.quantity')
      .filter({ has: page.getByText(tier.name, { exact: true }) })
      .locator('[data-seat-link]')
      .click();
    await heading(page, 'Choose seats');
    if (tier.id === 'balcony')
      assert.ok(
        await page.getByLabel('A2 (Sold)', { exact: true }).isDisabled(),
      );
    else assert.ok(await page.getByLabel('A2', { exact: true }).isChecked());
    await page.getByRole('link', { name: 'Return to tickets' }).click();
  }
}
