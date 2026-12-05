import { itemPages } from '../public/pagination.js';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { catalogIds, originalCatalogIds } from '../public/catalog-ids.js';
import { catalog } from '../public/catalog.js';

const base = (process.env.GATEHOUSE_API || 'http://127.0.0.1:8080/api').replace(/\/+$/, '');
const idFile = new URL('../public/catalog-ids.js', import.meta.url);
const privateDir = new URL('../.private/', import.meta.url);
const lockFile = new URL('catalog-seed.lock', privateDir);
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const additions = catalog.filter((row) => !Object.hasOwn(originalCatalogIds, row.art));

export function previewApi(fetcher = fetch) {
  return async (path, { token, body, method = body === undefined ? 'GET' : 'POST' } = {}) => {
    const response = await fetcher(base + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) throw Object.assign(new Error(`Preview API ${response.status} at ${path.split('?')[0]}`), {status:response.status});
    return data;
  };
}

async function list(api, path, token) {
  const items = [];
  for await (const rows of itemPages(query => api(path + query, { token }))) items.push(...rows);
  return items;
}

function eventBody(row) {
  return {
    title: row.title,
    description: row.description,
    timezone: 'America/Toronto',
    starts_at_local: row.date + 'T' + row.start,
    ends_at_local: row.date + 'T' + row.end,
  };
}

export async function planCatalogSeed(api, { ids = catalogIds, token, targetOrgId, rows = additions, recoverMissing = false } = {}) {
  if ((await api('/health')).status !== 'ok') throw new Error('Preview health check failed');
  const anchors = await Promise.all(
    Object.values(originalCatalogIds).map(async (id) => {
      const { event } = await api('/events/' + id);
      if (event?.id !== id || !uuidPattern.test(event.org_id))
        throw new Error('Original catalog IDs did not attest the preview');
      return event.org_id;
    }),
  );
  const [anchorOrg] = anchors;
  if (anchors.some((id) => id !== anchorOrg)) throw new Error('Original catalog organization mismatch');

  const orgId = targetOrgId || anchorOrg;
  const orgPath = '/orgs/' + orgId;
  let events;
  if (token) {
    const memberships = await list(api, '/orgs', token);
    if (!memberships.some((org) => org.id === orgId && org.role === 'owner'))
      throw new Error('Supplied credential must belong to an owner of the original catalog');
    events = await list(api, orgPath + '/events', token);
  } else {
    events = await list(api, '/events');
  }
  const catalogOrgs = new Set([orgId]);
  if (!token) {
    const bindings = new Set(additions.map(row => ids[row.art]).filter(Boolean));
    for (const event of events) if (bindings.has(event.id)) catalogOrgs.add(event.org_id);
  }
  events = events.filter(event => catalogOrgs.has(event.org_id));

  const entries = rows.map((row) => {
    const body = eventBody(row);
    const boundId = ids[row.art];
    let matches = boundId ? events.filter(event => event.id === boundId) : [];
    if (!matches.length && (!boundId || recoverMissing))
      matches = events.filter(event => Object.entries(body).every(([key, value]) => event[key] === value));
    if (matches.length > 1 || (token && boundId && !matches.length && !recoverMissing))
      throw new Error(`Could not uniquely identify ${row.title} in the original catalog`);
    const [event] = matches;
    if (event && !Object.entries(body).every(([key, value]) => event[key] === value))
      throw new Error(`Unexpected listing for ${row.title}`);
    return { row, body, event, boundId };
  });
  return { orgId, entries };
}

const tierFor = row => ({ name: 'General admission', price_cents: row.price, quantity: row.capacity, max_per_order: 4 });
function checkTier(row, types) {
  if (types?.length !== 1 || !Object.entries(tierFor(row)).every(([key, value]) => types[0][key] === value))
    throw new Error(`Unexpected ticket configuration for ${row.title}`);
}

export async function applyCatalogSeed(api, { token, ids = catalogIds, saveIds, onPlan, targetOrgId, rows, recoverMissing }) {
  if (!token) throw new Error('Set GATEHOUSE_CATALOG_OWNER_TOKEN to apply the preview seed');
  const plan = await planCatalogSeed(api, { ids, token, targetOrgId, rows, recoverMissing });
  onPlan?.(plan);
  const resultIds = { ...ids };
  const eventsPath = '/orgs/' + plan.orgId + '/events';
  let published = 0;
  for (const { row, body, event: existing } of plan.entries) {
    const event = existing ?? (await api(eventsPath, { token, body })).event;
    if (!uuidPattern.test(event?.id) || event.org_id !== plan.orgId)
      throw new Error('Preview returned an event outside its catalog organization');
    const eventPath = eventsPath + '/' + event.id;
    const { event: current, ticket_types: types } = await api(eventPath, { token });
    if (current?.id !== event.id || current.org_id !== plan.orgId ||
        !Object.entries(body).every(([key, value]) => current[key] === value))
      throw new Error(`Unexpected listing for ${row.title}`);
    if (current.status === 'cancelled') throw new Error(`Catalog listing was cancelled: ${row.title}`);
    if (!['published', 'draft'].includes(current.status)) throw new Error(`Unexpected listing status for ${row.title}`);
    const needsTier = current.status === 'draft' && types?.length === 0;
    if (!needsTier) checkTier(row, types);
    if (resultIds[row.art] !== event.id) {
      resultIds[row.art] = event.id;
      await saveIds(resultIds);
    }
    if (needsTier) await api(eventPath + '/ticket-types', { token, body: tierFor(row) });
    if (current.status === 'published') continue;
    await api(eventPath + '/publish', { token, method:'POST' });
    published++;
  }
  return { published, ids: resultIds };
}

async function saveIds(ids) {
  const appended = Object.fromEntries(additions.filter((row) => ids[row.art]).map((row) => [row.art, ids[row.art]]));
  const source = await readFile(idFile, 'utf8');
  const pattern = /^const appendedCatalogIds = \{[^}]*\};$/m;
  if (!pattern.test(source)) throw new Error('Cannot find the appended catalog ID block');
  const updated = source.replace(pattern, 'const appendedCatalogIds = ' + JSON.stringify(appended, null, 2) + ';');
  const temporary = new URL('./catalog-ids-' + randomUUID() + '.tmp', idFile);
  await writeFile(temporary, updated, { flag: 'wx' });
  try {
    await rename(temporary, idFile);
  } finally {
    await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
}

function printPlan({ orgId, entries }) {
  console.log('Attested preview catalog organization ' + orgId);
  for (const { row, event, boundId } of entries) {
    const status = event ? `${event.status} ${event.id}` : boundId ? `unconfirmed ${boundId}` : 'missing';
    console.log(`${row.art.padEnd(6)} ${status}  ${row.title}`);
  }
}

// A separate local fixture owns only the four later public listings. It never needs an existing host’s credentials.
async function openFixtureOwner(api) {
  const profile = new URL('catalog-fixture.json', privateDir);
  let login;
  try { login=JSON.parse(await readFile(profile,'utf8')); }
  catch (err) {
    if(err.code !== 'ENOENT') throw err;
    const namespace=randomUUID();
    login={email:'catalog-'+namespace+'@gatehouse.invalid',password:randomUUID()+randomUUID(),slug:'listings-'+namespace.replaceAll('-','')};
    await writeFile(profile,JSON.stringify(login),{flag:'wx',mode:0o600});
  }
  const credentials={email:login.email,password:login.password};
  let auth;
  try { auth=await api('/auth/login',{body:credentials}); }
  catch (err) {
    if(err.status!==401) throw err;
    auth=await api('/auth/register',{body:{...credentials,name:'Gatehouse event listings'}});
  }
  const {token}=auth;
  const slug=login.slug.slice(0,40);
  let org=(await list(api,'/orgs',token)).find(item=>item.role==='owner' && item.slug===slug);
  if(!org) ({org}=await api('/orgs',{token,body:{name:'Toronto event listings',slug}}));
  if(!uuidPattern.test(org.id)) throw new Error('Fixture organization was not available');
  return {token,targetOrgId:org.id};
}
// Validate every visible binding before opening a fixture owner or creating anything.
export async function completeCatalogSeed(api, { ids, saveIds, owner, onPlan }) {
  const plan = await planCatalogSeed(api, { ids, recoverMissing: true });
  onPlan?.(plan);
  const recovered = { ...ids };
  const missing = [];
  for (const { row, event, body } of plan.entries) {
    if (!event) {
      missing.push(row);
      continue;
    }
    const detail = await api('/events/' + event.id);
    if (!uuidPattern.test(event.id) || detail.event?.id !== event.id ||
        detail.event.status !== 'published' || detail.event.org_id !== event.org_id ||
        !Object.entries(body).every(([key, value]) => detail.event[key] === value))
      throw new Error(`Unexpected listing for ${row.title}`);
    checkTier(row, detail.ticket_types);
    recovered[row.art] = event.id;
  }
  if (plan.entries.some(({ row }) => recovered[row.art] !== ids[row.art])) await saveIds(recovered);
  if (!missing.length) return { published: 0, ids: recovered };
  return applyCatalogSeed(api, { ...await owner(), ids: recovered, saveIds, onPlan,
    rows: missing, recoverMissing: true });
}

async function main(args) {
  if (args.length > 1 || (args.length && !['--preview', '--apply','--create-fixture'].includes(args[0])))
    throw new Error('Usage: seed.mjs [--preview | --apply | --create-fixture]');
  const api = previewApi();
  const token = process.env.GATEHOUSE_CATALOG_OWNER_TOKEN;
  if (!args.length || args[0] === '--preview') {
    printPlan(await planCatalogSeed(api, { token }));
    return;
  }
  if (!token && args[0] !== '--create-fixture') throw new Error('Set GATEHOUSE_CATALOG_OWNER_TOKEN or explicitly create a local fixture');
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  const lock = await open(lockFile, 'wx', 0o600).catch((error) => {
    if (error.code === 'EEXIST') throw new Error('Another preview seed holds the catalog lock');
    throw error;
  });
  try {
    const fresh = await import(idFile.href + '?afterLock=' + randomUUID());
    const result = await completeCatalogSeed(api, {
      ids: fresh.catalogIds, saveIds, onPlan: printPlan,
      owner: () => args[0] === '--create-fixture' ? openFixtureOwner(api) : { token },
    });
    console.log('Published ' + result.published + ' event listings.');
  } finally {
    await lock.close();
    await unlink(lockFile);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
