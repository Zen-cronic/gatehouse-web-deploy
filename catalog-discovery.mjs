import { DEMO } from './server-session.mjs';

// Recorded by the preview's server-side workspace provisioner before discovery filtering.
const earlierEventIds = [
  'a87322bb-db62-439d-9289-5bbda1e9d33d',
  '0d808cb3-49c4-4049-b4ff-c96c1c6bd063',
  'ea73c338-5f18-4561-9a73-611d481fcf97',
  '00e360cb-7c79-44fc-944a-e6983ef8a9e9',
  '64cd29b3-b6e8-4a42-a41e-f5704da42476',
];
const registries = new WeakMap();

export function rehearsalEvents(sessions) {
  if (registries.has(sessions)) return registries.get(sessions);

  const db = sessions.db;
  db.exec(`CREATE TABLE IF NOT EXISTS rehearsal_events (
    event_id TEXT PRIMARY KEY
  )`);
  const remember = db.prepare('INSERT OR IGNORE INTO rehearsal_events VALUES (?)');
  for (const id of earlierEventIds) remember.run(id);

  // Earlier fixtures lived only in expiring sessions. Import provisioner-owned
  // IDs before those rows are swept. Only the event ID leaves the row.
  db.prepare(`INSERT OR IGNORE INTO rehearsal_events (event_id)
    SELECT json_extract(data, '$.event_id') FROM sessions WHERE name = ?
      AND json_type(data, '$.event_id') = 'text'
      AND json_type(data, '$.namespace') = 'text'
      AND json_extract(data, '$.owner.email') = 'owner-' || json_extract(data, '$.namespace') || '@gatehouse.invalid'
      AND json_extract(data, '$.staff.email') = 'staff-' || json_extract(data, '$.namespace') || '@gatehouse.invalid'`).run(DEMO);

  const list = db.prepare('SELECT event_id FROM rehearsal_events');
  const registry = {
    remember(eventId) {
      remember.run(eventId);
    },
    discoverable(events) {
      const rehearsalIds = new Set(list.all().map((row) => row.event_id));
      // Deploy copy: the registry lives on a disk that a free host wipes on
      // restart, so also hide the sample workspace's fixed event by title.
      return events.filter((event) => !rehearsalIds.has(event.id) && event.title !== 'Studio open house');
    },
  };
  registries.set(sessions, registry);
  return registry;
}
