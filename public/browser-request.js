const storageKey = 'gatehouse.origin-proof';
let proofPromise;
const storageError = () => Object.assign(new Error('Browser storage unavailable'), {code:'storage_unavailable'});
export function savedValue(key) {try{return localStorage.getItem(key);}catch{return null;}}
export function storageAvailable(){try{void localStorage.length;void sessionStorage.length;return true;}catch{return false;}}


async function browserProof() {
  if (!proofPromise) {
    const obtain = () => {
      if(!storageAvailable())throw storageError();
      const saved = savedValue(storageKey);
      if (/^[0-9a-f]{64}$/.test(saved || '')) return saved;
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const hex = '0123456789abcdef';
      const proof = Array.from(bytes, byte => hex[byte >> 4] + hex[byte & 15]).join('');
      try{localStorage.setItem(storageKey, proof);}catch{throw storageError();}
      return proof;
    };
    proofPromise = (navigator.locks ? navigator.locks.request('gatehouse-origin-proof', obtain) : Promise.resolve().then(obtain)).catch(error => { proofPromise = null; throw error; });
  }
  return proofPromise;
}

export function actorHeaders(actor) {
  if (!actor) return {};
  if (actor.id) return { 'X-Gatehouse-Expect-Kind': 'named', 'X-Gatehouse-Expect-User': actor.id };
  return { 'X-Gatehouse-Expect-Kind': actor.kind || 'guest', 'X-Gatehouse-Expect-Actor': actor.guest };
}

export async function localFetch(path, options = {}) {
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith('/local/')) throw new TypeError('A local service route is required.');
  const headers = new Headers(options.headers);
  const publicRead=(options.method||'GET')==='GET' && (/^\/local\/(?:api\/)?events(?:\/[\w-]+(?:\/cover)?)?$/.test(url.pathname)||/^\/local\/api\/events\/[\w-]+\/ticket-types\/[\w-]+\/seats$/.test(url.pathname)||url.pathname==='/local/api/health');
  if (!publicRead) {
    headers.set('X-Gatehouse-Browser', await browserProof());
    if (!headers.has('X-Gatehouse-Expect-Kind') && savedValue('gatehouse.account') === 'signed-in') headers.set('X-Gatehouse-Expect-Kind', 'named');
  }
  return fetch(url, { ...options, headers, redirect: 'error', credentials: 'same-origin' });
}
