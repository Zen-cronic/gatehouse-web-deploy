import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { catalog, catalogFor, posterArtFor } from '../public/catalog.js';
import { originalCatalogIds } from '../public/catalog-ids.js';
import { cover } from '../public/workspace-ui.js';
import { rehearsalEvents } from '../catalog-discovery.mjs';
import { demoHandler } from '../demo-workspace.mjs';
import { createHandler } from '../server.mjs';
import { DEMO, SessionStore } from '../server-session.mjs';
import { applyCatalogSeed, planCatalogSeed, previewApi } from '../scripts/seed.mjs';

const catalogRows = catalog.filter((event) => !Object.hasOwn(originalCatalogIds, event.art));

test('studio listings keep a stable cover across views and preserve organizer uploads', () => {
  const event = { id: '46fd52e8-9920-465e-afec-db73a3952135', title: 'Studio open house' };
  assert.equal(posterArtFor(event), 'studio-letterpress');
  assert.equal(posterArtFor({ ...event, ticket_types: [] }), posterArtFor(event));
  assert.equal(posterArtFor({ ...event, cover_url: '/cover' }), undefined);
  const printRoom = { id: '883701c4-1895-48a1-be9c-829f306538dd', title: 'Print room walk-through' };
  assert.equal(posterArtFor(printRoom), 'studio-print-room');
  assert.equal(posterArtFor({ ...event, id: randomUUID() }), undefined);
  assert.equal(posterArtFor({ ...printRoom, id: randomUUID() }), undefined);
  assert.equal(posterArtFor({ ...event, id: originalCatalogIds.record }), 'record');
  assert.ok(cover(event).includes('src="/posters/studio-letterpress.webp"'));
  assert.ok(cover({ ...event, cover_url: '/cover' }).includes('src="/local/api/events/' + event.id + '/cover"'));
  assert.equal(cover({ ...event, id: randomUUID() }), '');
});

const earlierRehearsals = [
  'a87322bb-db62-439d-9289-5bbda1e9d33d',
  '0d808cb3-49c4-4049-b4ff-c96c1c6bd063',
  'ea73c338-5f18-4561-9a73-611d481fcf97',
];

test('the four additions have distinct dates, venues, neighborhoods, prices and WebP covers', async () => {
  assert.equal(catalog.length, 8);
  assert.deepEqual(catalogRows.map((event) => event.art), ['clay', 'supper', 'stars', 'dance']);
  for (const key of ['date', 'description', 'venue', 'area', 'price'])
    assert.equal(new Set(catalogRows.map((event) => event[key])).size, 4);
  assert.equal(catalogRows.filter((event) => event.price === 0).length, 1);
  const covers = await Promise.all(catalogRows.map((event) => readFile(
    new URL(`../public/posters/${event.art}.webp`, import.meta.url),
  )));
  for (const cover of covers) assert.equal(cover.subarray(8, 12).toString(), 'WEBP');
  assert.equal(new Set(covers.map((cover) => cover.toString('base64'))).size, 4);
  assert.equal(catalogFor({ id: originalCatalogIds.record }).title, 'Side A, Side B');
  assert.deepEqual(catalogFor({ id: randomUUID(), title: 'Side A, Side B' }), {});
});

test('discovery filters server-provisioned IDs and retains unrelated events with the same title and price', (t) => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const rehearsalOrg = randomUUID();
  const earlierOrg = randomUUID();
  const independentOrg = randomUUID();
  const migratedEvent=randomUUID(), newEvent=randomUUID(), manualEvent=randomUUID();
  const namespace = randomUUID();
  sessions.insert.run(randomUUID(), DEMO, JSON.stringify({
    org_id: earlierOrg, event_id:migratedEvent,
    namespace,
    owner: { email: `owner-${namespace}@gatehouse.invalid` },
    staff: { email: `staff-${namespace}@gatehouse.invalid` },
  }), Date.now() - 1);
  sessions.insert.run(randomUUID(), DEMO, JSON.stringify({
    org_id: independentOrg, event_id:manualEvent,
    namespace,
    owner: { email: 'other-owner@example.com' },
    staff: { email: 'other-staff@example.com' },
  }), Date.now() + 86400000);
  const registry = rehearsalEvents(sessions);
  registry.remember(newEvent);
  sessions.expired.run(Date.now());
  const independent = { id: randomUUID(), org_id: independentOrg, title: 'Studio open house', price: 1200 };
  const items = [...earlierRehearsals, migratedEvent, newEvent].map(id => ({...independent,id,org_id:rehearsalOrg}));
  const sameOrg={...independent,id:manualEvent,org_id:rehearsalOrg};
  items.push(independent,sameOrg);
  assert.deepEqual(registry.discoverable(items),[independent,sameOrg]);
  assert.equal(items.length,7);
});

test('the workspace provisioner records its event before it can publish', async (t) => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const orgId = randomUUID(), eventId=randomUUID();
  const req = Readable.from([Buffer.from('{"role":"owner"}')]);
  req.headers = { host: '127.0.0.1:18480', 'x-gatehouse-browser': 'a'.repeat(64) };
  const headers = new Map();
  const res = { req, getHeader: (name) => headers.get(name), setHeader: (name, value) => headers.set(name, value) };
  const openDemo = demoHandler(sessions, async (path, { body }) => {
    if (path === '/auth/register') return { token: randomUUID(), user: { id: randomUUID(), email: body.email } };
    if (path === '/orgs') return { org: { id: orgId } };
    if(path===`/orgs/${orgId}/members`)return {member:{}};
    if(path===`/orgs/${orgId}/events`)return {event:{id:eventId}};
    assert.equal(path,`/orgs/${orgId}/events/${eventId}/ticket-types`);
    assert.deepEqual(rehearsalEvents(sessions).discoverable([{ id:eventId,org_id:orgId }]), []);
    throw new Error('fixture stops before publishing');
  });
  await assert.rejects(openDemo(req, res), /fixture stops before publishing/);
});

test('direct event links and organization calendars still open rehearsals', async (t) => {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const event = { id: earlierRehearsals[0], org_id:randomUUID(), title: 'Studio open house' };
  const manual={...event,id:randomUUID()};
  assert.deepEqual(rehearsalEvents(sessions).discoverable([event]), []);
  const handler = createHandler({ sessions, fetcher: async (url) => {
    const address = new URL(url);
    if (address.pathname === `/api/events/${event.id}`)
      return Response.json({ event, ticket_types: [{ price_cents: 1200 }] });
    assert.equal(address.pathname, '/api/events');
    if(!address.searchParams.get('org'))return Response.json({items:[event,manual]});
    assert.equal(address.searchParams.get('org'), 'studio-rehearsal');
    return Response.json({ items: [event] });
  } });
  const get = async (url) => {
    const req = Readable.from([]);
    Object.assign(req, { url, method: 'GET', headers: { host: '127.0.0.1:18480' } });
    const headers = new Map();
    const chunks = [];
    const res = new Writable({ write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
    Object.assign(res, {
      statusCode: 200,
      setHeader: (name, value) => headers.set(name, value),
      getHeader: (name) => headers.get(name),
    });
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    return JSON.parse(Buffer.concat(chunks));
  };
  assert.deepEqual(await get('/local/events'),{events:[manual]});
  assert.deepEqual(await get(`/local/events/${event.id}`), { event, tickets: [{ price_cents: 1200 }] });
  assert.deepEqual(await get('/local/api/events?org=studio-rehearsal'), { items: [event] });
});

function fixture({ loseCreate = false, loseTier = false } = {}) {
  const owner = 'catalog-test-owner';
  const orgId = randomUUID();
  const otherOrg = randomUUID();
  const scoped = '/orgs/' + orgId + '/events';
  const events = catalog.filter((event) => originalCatalogIds[event.art]).map((event) => ({
    id: originalCatalogIds[event.art], org_id: orgId, title: event.title, status: 'published',
  }));
  const clay = catalogRows[0];
  const sameTitle = {
    id: randomUUID(), org_id: otherOrg, title: clay.title, description: clay.description,
    timezone: 'America/Toronto', starts_at_local: clay.date + 'T' + clay.start,
    ends_at_local: clay.date + 'T' + clay.end, status: 'published',
  };
  events.push(sameTitle);
  const tiers = new Map();
  const writes = [];
  const api = previewApi(async (url, init) => {
    const address = new URL(url);
    assert.equal(address.origin, 'http://127.0.0.1:18481');
    assert.equal(init.redirect, 'error');
    const path = address.pathname.slice(4);
    const allowed = new Headers(init.headers).get('authorization') === `Bearer ${owner}`;
    if (path === '/health') return Response.json({ status: 'ok' });
    if (path === '/orgs') return Response.json({
      items: [{ id: otherOrg, role: 'owner' }, { id: orgId, role: allowed ? 'owner' : 'staff' }],
    });
    if (path === '/events' || path === scoped && init.method === 'GET') {
      const visible = path === '/events'
        ? events.filter((event) => event.status === 'published')
        : events.filter((event) => event.org_id === orgId);
      return Response.json(address.searchParams.has('cursor')
        ? { items: visible.slice(2) }
        : { items: visible.slice(0, 2), next_cursor: 'page/2' });
    }
    if (init.method === 'POST') {
      assert.ok(allowed && path.startsWith(scoped));
      writes.push(path);
    }
    if (path === scoped && init.method === 'POST') {
      const event = { ...JSON.parse(init.body), id: randomUUID(), org_id: orgId, status: 'draft' };
      events.push(event);
      if (loseCreate) {
        loseCreate = false;
        throw new Error('lost create response');
      }
      return Response.json({ event });
    }
    const id = path.startsWith(scoped) ? path.slice(scoped.length + 1).split('/')[0] : path.split('/')[2];
    const event = events.find((candidate) => candidate.id === id);
    assert.ok(event, path);
    if (path.endsWith('/ticket-types')) {
      const type = JSON.parse(init.body);
      assert.equal(tiers.has(id), false);
      tiers.set(id, [type]);
      if (loseTier) {
        loseTier = false;
        throw new Error('lost ticket response');
      }
      return Response.json({ ticket_type: type });
    }
    if (path.endsWith('/publish')) event.status = 'published';
    return Response.json({ event, ticket_types: tiers.get(id) ?? [] });
  });
  return { api, events, writes, owner, otherOrg, orgId, scoped, sameTitle, tiers };
}

test('seed previews without writes and appends only to the attested organization', async () => {
  const { api, events, writes, owner, orgId, sameTitle, tiers } = fixture();
  const plan = await planCatalogSeed(api);
  assert.equal(plan.orgId, orgId);
  assert.ok(plan.entries.every((entry) => !entry.event));
  assert.equal(writes.length, 0);

  await assert.rejects(applyCatalogSeed(api, { token: 'wrong-role' }), /owner of the original catalog/);
  assert.equal(writes.length, 0);
  let ids = { ...originalCatalogIds };
  const result = await applyCatalogSeed(api, { token: owner, ids, saveIds: (next) => { ids = { ...next }; } });
  assert.equal(result.published, 4);
  assert.equal(writes.length, 12);
  assert.equal(events.length, 9);
  for (const [key, id] of Object.entries(originalCatalogIds)) assert.equal(ids[key], id);
  for (const row of catalogRows) {
    const id = ids[row.art];
    assert.notEqual(id, sameTitle.id);
    assert.ok(events.some((event) => event.id === id && event.org_id === orgId && event.status === 'published'));
    assert.equal(tiers.get(id)[0].price_cents, row.price);
  }
  const repeated = await applyCatalogSeed(api, { token: owner, ids, saveIds: () => assert.fail('rewrote IDs') });
  assert.deepEqual(repeated, { published: 0, ids });
  assert.equal(writes.length, 12);
});

test('seed resumes a draft after lost write replies without creating another listing or tier', async () => {
  const { api, events, writes, owner, scoped } = fixture({ loseCreate: true, loseTier: true });
  let ids = { ...originalCatalogIds };
  const apply = () => applyCatalogSeed(api, { token: owner, ids, saveIds: (next) => { ids = { ...next }; } });
  await assert.rejects(apply(), /lost create response/);
  const draft = events.at(-1);
  await assert.rejects(apply(), /lost ticket response/);
  assert.equal(ids.clay, draft.id);
  assert.equal((await apply()).published, 4);
  assert.equal(writes.filter((path) => path === scoped).length, 4);
  assert.equal(writes.filter((path) => path === scoped + '/' + draft.id + '/ticket-types').length, 1);
});

test('seed refuses a different organization when the original event IDs disagree', async () => {
  const { api, events, writes, owner, otherOrg } = fixture();
  events.find((event) => event.id === originalCatalogIds.paper).org_id = otherOrg;
  await assert.rejects(applyCatalogSeed(api, { token: owner }), /catalog organization mismatch/);
  assert.equal(writes.length, 0);
});

test('the shipped manifest can be restored and incomplete published bindings repaired without provisioning', async () => {
  const { catalogIds } = await import('../public/catalog-ids.js');
  const { completeCatalogSeed } = await import('../scripts/seed.mjs');
  const { api, owner, orgId, tiers, writes } = fixture();
  let ids = { ...catalogIds }, opens = 0;
  const apply = () => completeCatalogSeed(api, { ids, saveIds: next => { ids = { ...next }; },
    owner: () => { opens++; return { token: owner, targetOrgId: orgId }; } });
  assert.equal((await apply()).published, 4);
  assert.equal(opens, 1);
  assert.notEqual(ids.clay, catalogIds.clay);
  const clay = ids.clay;
  delete ids.clay;
  assert.equal((await apply()).published, 0);
  assert.equal(ids.clay, clay);
  assert.equal(opens, 1);
  for (const field of ['price_cents', 'quantity']) {
    tiers.get(clay)[0][field]++;
    await assert.rejects(apply(), /Unexpected ticket configuration/);
    tiers.get(clay)[0][field]--;
  }
  assert.equal(opens, 1);
  assert.equal(writes.length, 12);
});

test('owner-visible drafts are validated before any tier or publish write', async () => {
  const { api, events, writes, owner } = fixture({ loseCreate: true });
  const ids = { ...originalCatalogIds };
  const options = { token: owner, ids, saveIds: () => {} };
  await assert.rejects(applyCatalogSeed(api, options), /lost create response/);
  ids.clay = events.at(-1).id;
  events.at(-1).title = 'Handmade ceramics';
  await assert.rejects(applyCatalogSeed(api, options), /Unexpected listing/);
  assert.equal(writes.length, 1);
});

test('public seed repair finds unbound published additions in the separately bound fixture organization', async () => {
  const { completeCatalogSeed } = await import('../scripts/seed.mjs');
  const { api, owner, events, otherOrg } = fixture();
  // Remove the incidental copy before reusing that organization for the fixture.
  events.pop();
  const seeded = await applyCatalogSeed(api, { token: owner, ids: originalCatalogIds, saveIds() {} });
  const ids = { ...seeded.ids };
  for (const row of catalogRows) events.find(e => e.id === ids[row.art]).org_id = otherOrg;
  for (const binding of [undefined, randomUUID()]) {
    if (binding) ids.dance = binding;
    else delete ids.dance;
    let saved;
    await completeCatalogSeed(api, { ids, saveIds: next => { saved = next; }, owner: assert.fail });
    assert.deepEqual(saved, seeded.ids);
  }
});

test('all paginated readers terminate on a malformed continuation', async () => {
  const { itemPages } = await import('../public/pagination.js');
  for (const cursor of [{}, ['page'], 1, false]) {
    let reads = 0;
    const collect = async () => {
      for await (const items of itemPages(() => {
        assert.equal(++reads, 1);
        return { items: [], next_cursor: cursor };
      })) assert.fail('yielded a malformed page');
    };
    await assert.rejects(collect(), { status: 502, code: 'unavailable' });
  }
});
