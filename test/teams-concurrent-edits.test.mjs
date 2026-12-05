import assert from 'node:assert/strict';
import test from 'node:test';
import { teamAction, teamPage } from '../public/teams.js';
import { humanError } from '../public/workspace-ui.js';

const teamsPath = 'orgs/studio/teams';
const musicPath = `${teamsPath}/music`;
const original = fields => ({ 'X-Gatehouse-Original-Team': encodeURIComponent(JSON.stringify(fields)) });

function setup(t, { preview = false, deleteError } = {}) {
  // Node has no HTML form element. Supply the entries a browser would collect.
  t.mock.method(globalThis, 'FormData', function (fields) {
    return Object.entries(fields);
  });
  const user = { id: 'actor' };
  const membership = { user, role: 'owner' };
  const music = { id: 'music', name: 'Music', parent_team_id: 'east' };
  const teams = [
    { id: 'east', name: 'East', parent_team_id: null },
    { id: 'west', name: 'West', parent_team_id: null },
    music,
  ];
  const events = [];
  const members = [membership];
  const rosters = new Map();
  const calls = [];
  const ctx = {
    user,
    org: { id: 'studio' },
    base: '#/host/studio',
    async list(path) {
      if (path === 'orgs/studio/members') return structuredClone(members);
      if (path === 'orgs/studio/events') return structuredClone(events);
      if (path === teamsPath) {
        if (preview) {
          throw Object.assign(new Error('route_not_found'), { status: 404, code: 'route_not_found' });
        }
        return structuredClone(teams);
      }
      if (/^orgs\/studio\/teams\/[^/]+\/members$/.test(path)) return structuredClone(rosters.get(path.split('/')[3]) || []);
      assert.fail(`Unexpected read: ${path}`);
    },
    async api(path, request) {
      calls.push({ path, ...structuredClone(request) });
      if (path === musicPath && request.method === 'PATCH') {
        Object.assign(music, request.body);
        return { team: structuredClone(music) };
      }
      if (path === musicPath && request.method === 'DELETE' && deleteError) {
        throw deleteError;
      }
      assert.fail(`Unexpected write: ${request.method} ${path}`);
    },
  };
  return {
    music, teams, events, calls, membership, members, rosters,
    index: () => teamPage(ctx, ['teams']),
    detail: (id = 'music') => teamPage(ctx, ['teams', id]),
    submit: (action, fields) => teamAction(ctx, action, fields),
  };
}

function formFields(html, action) {
  const markup = html.match(new RegExp(`<form data-work-form="${action}"[^>]*>(.*?)</form>`))?.[1];
  assert.ok(markup, `Expected ${action} form in preview`);
  const fields = {};
  for (const [, name, value] of markup.matchAll(/<input type="(?:hidden|text)" name="(\w+)"[^>]* value="([^"]*)">/g)) {
    fields[name] = value.replaceAll('&quot;', '"').replaceAll('&#39;', "'")
      .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  }
  const parent = markup.match(/<select name="parent_team_id">(.*?)<\/select>/)?.[1];
  if (parent) fields.parent_team_id = parent.match(/<option value="([^"]*)" selected>/)?.[1];
  return fields;
}

test('stale rename sends only the name and preserves a move to another parent', async (t) => {
  const { music, teams, calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-update');
  music.parent_team_id = 'west';
  teams.shift(); // The old parent was removed after the move.

  await submit('team-update', { ...form, name: '  Live music  ' });

  assert.deepEqual(calls, [{ path: musicPath, method: 'PATCH', headers: original({ name: 'Music' }), body: { name: 'Live music' } }]);
  assert.equal(music.parent_team_id, 'west');
});

test('stale reparent sends null for root and preserves a concurrent rename', async (t) => {
  const { music, calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-update');
  music.name = 'Live music';

  await submit('team-update', { ...form, parent_team_id: '' });

  assert.deepEqual(calls, [{ path: musicPath, method: 'PATCH', headers: original({ parent_team_id: 'east' }), body: { parent_team_id: null } }]);
  assert.equal(music.name, 'Live music');
});

test('a form can change both fields from a root team', async (t) => {
  const { music, calls, detail, submit } = setup(t);
  music.name = 'Music & sound';
  music.parent_team_id = null;
  const form = formFields(await detail(), 'team-update');
  await submit('team-update', { ...form, name: 'Live music', parent_team_id: 'west' });
  assert.deepEqual(calls, [{
    path: musicPath, method: 'PATCH', headers: original({ name: 'Music & sound', parent_team_id: null }), body: { name: 'Live music', parent_team_id: 'west' },
  }]);
});

for (const [field, upstream, label] of [
  ['name', 'Community music', 'team name'],
  ['parent_team_id', null, 'parent team'],
]) {
  test(`a concurrent ${label} change blocks the whole edit`, async (t) => {
    const { music, calls, detail, submit } = setup(t);
    const form = formFields(await detail(), 'team-update');
    music[field] = upstream;

    await assert.rejects(
      submit('team-update', { ...form, name: 'Live music', parent_team_id: 'west' }),
      (error) => error.code === 'team_edit_conflict' &&
        humanError(error) === `The ${label} changed. Refresh Teams and try again.`,
    );
    assert.deepEqual(calls, []);
  });
}

test('saving an unchanged stale form does not write', async (t) => {
  const { music, calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-update');
  music.name = 'Live music';
  music.parent_team_id = 'west';

  assert.equal((await submit('team-update', form)).message, 'No team changes to save.');
  assert.deepEqual(calls, []);
});

test('an older form with no original values must be refreshed', async (t) => {
  const { calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-update');
  delete form.original_name;
  delete form.original_parent_team_id;
  await assert.rejects(submit('team-update', form), { code: 'team_edit_outdated' });
  assert.deepEqual(calls, []);
});

test('reparenting still checks the current hierarchy', async (t) => {
  const { teams, calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-update');
  teams.find(({ id }) => id === 'west').parent_team_id = 'music';
  await assert.rejects(submit('team-update', { ...form, parent_team_id: 'west' }), { code: 'team_cycle' });
  assert.deepEqual(calls, []);
});

test('staff cannot edit team settings through a previously rendered owner form', async (t) => {
  const { membership, calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-update');
  membership.role = 'staff';
  assert.doesNotMatch(await detail(), /data-work-form="team-update"/);
  await assert.rejects(submit('team-update', { ...form, name: 'Live music' }), { code: 'forbidden' });
  assert.deepEqual(calls, []);
});

test('cancelled events remain visible without assignment controls and permanently block deletion', async (t) => {
  const { events, index, detail } = setup(t);
  events.push(
    { id: 'record-fair', title: 'Record fair', status: 'cancelled', team_id: 'music' },
    { id: 'screening', title: 'Screening', status: 'cancelled', team_id: null },
  );
  const catalog = await index();
  const page = await detail();
  assert.match(catalog, /Record fair/);
  assert.match(catalog, /Screening/);
  for (const html of [catalog, page]) {
    assert.match(html, /Cancelled/);
    assert.match(html, /Open event/);
    assert.doesNotMatch(html, /data-work-form="team-assign-event"/);
  }
  assert.match(page, /A cancelled event is permanently assigned to this team, so the team can’t be deleted\./);
  assert.doesNotMatch(page, /data-work-form="team-delete"/);
});

test('a stale assignment form is refused after cancellation', async (t) => {
  const { events, calls, detail, submit } = setup(t);
  const event = { id: 'record-fair', title: 'Record fair', status: 'published', team_id: 'music' };
  events.push(event);
  const page = await detail();
  assert.match(page, /Move or unassign this team’s events before deleting it\./);
  const form = formFields(page, 'team-assign-event');
  event.status = 'cancelled';
  await assert.rejects(submit('team-assign-event', { ...form, target_team_id: '' }), { code: 'event_cancelled' });
  assert.deepEqual(calls, []);
});

test('an old deletion form explains the new permanent blocker', async (t) => {
  const { events, calls, detail, submit } = setup(t);
  const form = formFields(await detail(), 'team-delete');
  events.push({ id: 'record-fair', title: 'Record fair', status: 'cancelled', team_id: 'music' });
  await assert.rejects(
    submit('team-delete', { ...form, confirmed: 'yes' }),
    (error) => /permanently assigned/.test(humanError(error)),
  );
  assert.deepEqual(calls, []);
});

test('a delete rejected after the fresh read explains the non-empty constraint', async (t) => {
  const deleteError = Object.assign(new Error('team_not_empty'), { status: 409, code: 'team_not_empty' });
  const { calls, detail, submit } = setup(t, { deleteError });
  const form = formFields(await detail(), 'team-delete');
  await assert.rejects(
    submit('team-delete', { ...form, confirmed: 'yes' }),
    (error) => humanError(error) === 'This team still has child teams or assigned events. Refresh Teams to see what’s blocking deletion.',
  );
  assert.deepEqual(calls, [{ path: musicPath, method: 'DELETE' }]);
});

test('the built-in Teams preview also preserves the other form’s edit', async (t) => {
  const { calls, detail, submit } = setup(t, { preview: true });
  const id = 'preview-team-music';
  const firstView = await detail(id);
  assert.match(firstView, /Teams preview uses example data/);
  const rename = formFields(firstView, 'team-update');
  const move = formFields(await detail(id), 'team-update');

  await submit('team-update', { ...move, parent_team_id: 'preview-team-production' });
  await submit('team-update', { ...rename, name: 'Live music' });

  assert.match(await detail(id), /<h1>Live music<\/h1><p>Level 2 under Production<\/p>/);
  assert.deepEqual(calls, []);
});

test('delete confirmation binds the exact staff who gain organization-wide access', async t => {
  const { detail, submit, members, rosters, calls } = setup(t);
  const alex = { user: { id: 'alex' }, role: 'staff' };
  const jo = { user: { id: 'jo' }, role: 'staff' };
  members.push(alex, jo);
  rosters.set('music', [alex, jo]);
  rosters.set('west', [jo]);
  const form = formFields(await detail(), 'team-delete');
  rosters.set('west', [alex]);
  await assert.rejects(submit('team-delete', { ...form, confirmed: 'yes' }), { code: 'team_access_changed' });
  assert.deepEqual(calls, []);
});
