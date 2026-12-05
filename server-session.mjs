import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync, openSync, closeSync, constants, fchmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { accountView, failure, guestTag } from './bridge.mjs';

// Setting: PORT is the local port this site listens on. It always binds to 127.0.0.1.
export const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
export const origin = 'http://127.0.0.1:' + port;
const { host } = new URL(origin);
const day = 86400;
// Keep neighboring previews from overwriting each other's named cookies.
// The proof check below provides the actual authentication boundary.
export const AUTH = 'gatehouse_session_' + port;
export const DEMO = 'gatehouse_workspace_' + port;
export const VISITOR = 'gatehouse_visitor';
export function requireBrowser(req) {
  const proof = req?.headers['x-gatehouse-browser'];
  if (req?.headers.host !== host || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof))
    throw failure(401, 'unauthenticated');
  return proof;
}
// A host cookie alone is visible to other ports. Its database lookup also
// needs the random proof held by this origin and supplied explicitly by JS.
const digest = (proof, key) =>
  createHash('sha256').update([origin, proof, key].join('\0')).digest('hex');
const flags = '; HttpOnly; SameSite=Strict; Path=/local/; Max-Age=';

export function cookie(req, name) {
  if (typeof req.headers.cookie !== 'string') return;
  const prefix = name + '=';
  const values = req.headers.cookie
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(prefix));
  return values.length === 1 ? values[0].slice(prefix.length) : undefined;
}
function setCookie(res, name, value, age) {
  const existing = [].concat(res.getHeader('Set-Cookie') || []);
  res.setHeader('Set-Cookie', [...existing, name + '=' + value + flags + age]);
}
export const clearCookie = (res, name) => setCookie(res, name, '', 0);

export function namedSession(sessions, req, bodyKind) {
  const headerKind = req.headers['x-gatehouse-expect-kind'];
  if (headerKind !== undefined && bodyKind !== undefined && bodyKind !== headerKind)
    throw failure(400, 'validation_error');
  const expected = headerKind ?? bodyKind;
  if (expected !== undefined && expected !== 'named' && expected !== 'guest')
    throw failure(400, 'validation_error');
  const named = sessions.get(req, AUTH);
  if (expected === 'named' && !named?.data.token) throw failure(401, 'unauthenticated');
  if (expected === 'guest' && named) throw failure(409, 'session_changed');
  return named;
}

// Bind opaque records to both their browser proof and their purpose.
export class SessionStore {
  constructor(path) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      try {
        fchmodSync(fd, 0o600);
      } finally {
        closeSync(fd);
      }
    }
    this.db = new DatabaseSync(path);
    this.db.exec(
      'PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL)',
    );
    this.read = this.db.prepare('SELECT data FROM sessions WHERE id=? AND name=? AND expires>?');
    this.insert = this.db.prepare('INSERT INTO sessions VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING');
    this.update = this.db.prepare('UPDATE sessions SET data=? WHERE id=? AND name=? AND expires>?');
    this.refresh = this.db.prepare(`UPDATE sessions SET data=json_set(data, '$.token', ?, '$.guest', ?)
      WHERE id=? AND name=? AND json_extract(data, '$.token') IS ?`);
    this.signOut = this.db.prepare(`UPDATE sessions SET data=json_set(json_remove(data, '$.token'),
      '$.guest', coalesce(json_extract(data, '$.guest'), ?)) WHERE id=? AND name=?`);
    this.remove = this.db.prepare('DELETE FROM sessions WHERE id=? AND name=?');
    this.expired = this.db.prepare('DELETE FROM sessions WHERE expires<=?');
    this.nextSweep = 0;
  }
  get(req, name) {
    let key = VISITOR;
    if (name !== VISITOR) {
      key = cookie(req, name);
      if (!key || !/^[a-zA-Z0-9_-]{43}$/.test(key)) return;
    } else if (!req.headers['x-gatehouse-browser']) return;
    const id = digest(requireBrowser(req), key);
    const row = this.read.get(id, name, Date.now());
    if (row) return { id, name, data: JSON.parse(row.data) };
  }
  issue(res, name, data) {
    const proof = requireBrowser(res.req);
    const now = Date.now();
    if (now >= this.nextSweep) {
      this.expired.run(now);
      this.nextSweep = now + 60_000;
    }
    // A guest wallet is recoverable for as long as the origin's random proof
    // and this database survive, including after the browser drops its cookies.
    const key = name === VISITOR ? VISITOR : randomBytes(32).toString('base64url');
    const id = digest(proof, key);
    const expires = name === VISITOR ? Number.MAX_SAFE_INTEGER : now + day * 1000;
    if (!this.insert.run(id, name, JSON.stringify(data), expires).changes) {
      if (name === VISITOR) return this.get(res.req, VISITOR);
      throw failure(503, 'unavailable');
    }
    if (name !== VISITOR) setCookie(res, name, key, day);
    return { id, name, data };
  }
  save(record) {
    return (
      this.update.run(JSON.stringify(record.data), record.id, record.name, Date.now()).changes === 1
    );
  }
  rememberUser(record, user) {
    if (record.name === AUTH && !record.data.userId) {
      record.data.userId = user.id;
      this.save(record);
    }
  }
  renewGuest(record, token) {
    // A proof-bound older visitor may only have its original bearer-derived tag.
    const guest = record.data.guest ?? guestTag(record.data.token ?? token);
    if (!this.refresh.run(token, guest, record.id, VISITOR, record.data.token ?? null).changes)
      throw failure(401, 'unauthenticated');
    record.data.token = token;
    record.data.guest = guest;
  }
  signOutGuest(record) {
    this.signOut.run(sessionTag(record), record.id, VISITOR);
  }
  revoke(record) {
    if (record) this.remove.run(record.id, record.name);
  }
  close() {
    this.db.close();
  }
}

export function sessionTag(identity) {
  return identity.name === AUTH
    ? guestTag('named\0' + identity.user.id)
    : identity.data.guest ?? guestTag(identity.data.token);
}
async function newBrowser(res, sessions, upstream, previous) {
  const login = {
    email: 'guest-' + randomUUID() + '@gatehouse.invalid',
    password: randomBytes(32).toString('hex'),
  };
  const { token } = await upstream('/auth/register', {
    method: 'POST',
    body: { name: 'Ticket holder', ...login },
  });
  if (typeof token !== 'string' || !token) throw failure(502, 'unavailable');
  const guest = guestTag(token);
  const data = { token, login, guest };
  if (!previous) return sessions.issue(res, VISITOR, data);
  // Replace only the unrecoverable record we checked, after registration succeeds.
  const changed = sessions.db.prepare('UPDATE sessions SET data=? WHERE id=? AND name=? AND data=?')
    .run(JSON.stringify(data), previous.id, VISITOR, JSON.stringify(previous.data));
  if (!changed.changes) throw failure(409, 'session_changed');
  return { ...previous, data };
}
// Renew only the guest account created for this browser. Verify before the
// requested operation so a payment or other write never needs to be replayed.
export function browserSessions(sessions, upstream) {
  const creatingGuests = new Map();
  const pending = new Map();
  async function verify(record) {
    if (record.data.token) {
      try {
        const { user } = await upstream('/me', { token: record.data.token });
        const account = accountView(user);
        sessions.rememberUser(record, account);
        return { ...record, user: account };
      } catch (err) {
        if (err.status !== 401) throw err;
      }
    }
    if (record.name !== VISITOR || !record.data.login) throw failure(401, 'unauthenticated');
    const { token, user } = await upstream('/auth/login', { method: 'POST', body: record.data.login });
    if (typeof token !== 'string' || !token) throw failure(502, 'unavailable');
    const account = accountView(user);
    sessions.renewGuest(record, token);
    return { ...record, user: account };
  }
  async function resolve(req, { checkNamed = false, resumeGuest = false, expectKind, checkGuest = true } = {}) {
    const named = namedSession(sessions, req, expectKind);
    const expectedUser = req.headers['x-gatehouse-expect-user'];
    const expectedTag = req.headers['x-gatehouse-expect-actor'];
    if (expectedUser !== undefined && !named) throw failure(401, 'unauthenticated');
    if (named && !checkNamed && expectedTag === undefined) {
      if (expectedUser === undefined) return named;
      if (named.data.userId) {
        if (expectedUser !== named.data.userId) throw failure(409, 'session_changed');
        return named;
      }
    }
    const record = named ?? sessions.get(req, VISITOR);
    if (!record || (!record.data.token && !resumeGuest)) {
      if (expectedTag !== undefined) throw failure(401, 'unauthenticated');
      return;
    }
    if (record.name === VISITOR && !checkGuest && expectedTag === undefined) return record;
    if (!pending.has(record.id)) {
      pending.set(record.id, verify(record).finally(() => pending.delete(record.id)));
    }
    const identity = await pending.get(record.id);
    if ((expectedUser !== undefined && identity.user.id !== expectedUser) ||
        (expectedTag !== undefined && sessionTag(identity) !== expectedTag))
      throw failure(409, 'session_changed');
    return identity;
  }
  async function start(req, res, options) {
    const named = namedSession(sessions, req, options.expectKind);
    const previous = !named && sessions.get(req, VISITOR);
    let identity;
    try {
      identity = await resolve(req, { checkNamed: true, resumeGuest: true, expectKind: options.expectKind });
    } catch (error) {
      if (!options.restart || !previous || error.status !== 401) throw error;
    }
    if (!identity) {
      if (options.expectExisting && !options.restart) throw failure(401, 'unauthenticated');
      const proof = requireBrowser(req);
      if (!creatingGuests.has(proof)) {
        const creation = newBrowser(res, sessions, upstream, previous).finally(() => creatingGuests.delete(proof));
        creatingGuests.set(proof, creation);
      }
      identity = await creatingGuests.get(proof);
    }
    return { kind: identity.name === AUTH ? 'named' : 'guest', guest: sessionTag(identity) };
  }
  return { resolve, start };
}
