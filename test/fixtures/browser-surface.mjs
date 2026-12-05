// Exercise the actual module event handlers with a form surface and an injected, in-memory service.
export function surface(t, path, respond) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clicks = {}, events = {}, docEvents = {};
  const storage = () => {
    const rows = new Map();
    return {
      key: index => [...rows.keys()][index], get length() { return rows.size; },
      getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value),
      removeItem: key => rows.delete(key),
    };
  };
  const local = storage(), tab = storage(), notice = {};
  const address = new URL('http://127.0.0.1:18480/#' + path);
  const main = { html: '', querySelector: () => null, querySelectorAll: () => [],
    setAttribute() {}, removeAttribute() {}, focus() {},
    set innerHTML(html) {
      this.html = html;
      this.outcome = html.includes('id="payment-outcome"') ? { value: 'approve' } : null;
      this.walletCodes = html.includes('id="wallet-codes-0"') ? { innerHTML: '' } : null;
    },
    addEventListener(name, fn) { clicks[name] = fn; } };
  const doc = { body: { dataset: {} }, fonts: { ready: Promise.resolve() }, querySelectorAll: () => [],
    querySelector: key => ({ main, '.skip': { addEventListener() {} }, '#feedback': notice, '#payment-outcome': main.outcome }[key]),
    addEventListener(name, fn) { docEvents[name] = fn; } };
  const win = { addEventListener(name, fn) { events[name] = fn; }, scrollTo() {}, dispatchEvent(e) { events[e.type]?.(e); } };
  const globals = { document: doc, window: win, location: address, localStorage: local, sessionStorage: tab,
    ResizeObserver: class { disconnect() {} }, navigator: { locks: { request: (_, fn) => Promise.resolve().then(fn) } },
    fetch: async (url, opts) => {
      const result = await respond(new URL(url).pathname, opts);
      return Response.json(result.data, { status: result.status ?? 200 });
    } };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const clickButton = button => clicks.click({ target: { closest: selector => selector === 'button' ? button : null } });
  const click = action => clickButton({ dataset: { action }, hasAttribute: () => false, disabled: false });
  const input = (name, value) => clicks.input({ target: { name, value } });
  const seatLink = () => clicks.click({ target: { closest: selector => selector === '[data-seat-link]' ? {} : null } });
  return { main, local, tab, notice, click, clickButton, input, seatLink, events, docEvents, address };
}
