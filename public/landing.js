import { catalog, catalogFor } from './catalog.js';
import { h, localId } from './workspace-ui.js';

const discover = '/?look=poster#/';
const artFiles = new Set(catalog.map((item) => item.art));
const photo = (art, extra = '') =>
  artFiles.has(art) || art === 'door'
    ? '<img src="/posters/' + art + '.webp" alt="" ' + extra + '>'
    : '';
function eventTime(event) {
  const when = new Date(event.starts_at);
  const parts = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat('en-CA', {
      ...parts,
      timeZone: event.timezone || 'America/Toronto',
    }).format(when);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return new Intl.DateTimeFormat('en-CA', {
      ...parts,
      timeZone: 'UTC',
      timeZoneName: 'short',
    }).format(when);
  }
}
const eventLink = (event) => '/?look=poster#/event/' + localId(event.id);
const posters = [
  'record',
  'press',
  'film',
  'clay',
  'dance',
  'supper',
  'paper',
  'stars',
];

function artwork() {
  return (
    '<div class="lp-machine" aria-hidden="true"><div class="lp-table"><div class="lp-disc">' +
    '<div class="lp-runout"></div><div class="lp-label"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M2 29V13a14 14 0 0 1 28 0v16h-5V13a9 9 0 0 0-18 0v16zm8 0V13a6 6 0 0 1 12 0v16h-5V13a1 1 0 0 0-2 0v16z" fill="currentColor"/></svg>' +
    '<i></i></div></div><div class="lp-carrier">' +
    posters
      .map(
        (art, index) =>
          '<div class="lp-track lp-track-' +
          index +
          '"><div class="lp-sleeve">' +
          photo(art, 'draggable="false"') +
          '</div></div>',
      )
      .join('') +
    '</div></div></div>'
  );
}

export function landingPage() {
  return (
    '<div class="lp"><section class="lp-hero"><div class="lp-hero-copy"><h1>Go out in<br><span>Toronto.</span></h1>' +
    '<p>Listen to records, catch a short film or get your hands into clay. Find a local event and book your place.</p>' +
    '<div class="lp-links"><a class="lp-primary" href="' +
    discover +
    '">Discover events</a>' +
    '<a class="lp-secondary" href="#/host">Host an event</a></div></div>' +
    '<div class="lp-art-stage">' +
    artwork() +
    '<div class="lp-art-meta"><div data-landing-feature></div></div></div></section>' +
    '<section class="lp-program" aria-labelledby="lp-events-title"><div class="lp-program-head"><h2 id="lp-events-title">Featured events</h2>' +
    '<a class="lp-secondary" href="/?look=calendar#/">Open calendar</a></div><div data-landing-events aria-live="polite"><p>Loading events…</p></div></section>' +
    '<section class="lp-host"><div>' +
    photo('door', 'loading="lazy"') +
    '</div><div class="lp-host-copy">' +
    '<h2>Hosting an event?</h2><p>Set the date, sell tickets and check people in when the doors open.</p>' +
    '<a class="lp-primary" href="#/host">Open host workspace</a></div></section></div>'
  );
}

function upcoming(events) {
  const now = Date.now();
  const current = events.filter(
    (e) =>
      e.status === 'published' &&
      Date.parse(e.ends_at || e.starts_at) > now &&
      Number.isFinite(Date.parse(e.starts_at)),
  );
  return current
    .filter((e) => catalogFor(e).art)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}

function program(scheduled) {
  if (!scheduled.length)
    return (
      '<p>No featured events are scheduled. <a href="' +
      discover +
      '">Browse all events</a></p>'
    );
  return (
    '<div class="lp-agenda">' +
    scheduled
      .map((e) => {
        const info = catalogFor(e);
        return (
          '<a class="lp-entry" href="' +
          h(eventLink(e)) +
          '">' +
          photo(info.art, 'loading="lazy"') +
          '<div><small>' +
          h(eventTime(e)) +
          '</small><h3>' +
          h(e.title) +
          '</h3><p>' +
          h(info.venue) +
          '</p></div></a>'
        );
      })
      .join('') +
    '</div>'
  );
}

export function enhanceLanding(main, readEvents) {
  const hero = main.querySelector('.lp-hero');
  const art = main.querySelector('.lp-art-stage');
  const output = main.querySelector('[data-landing-events]');
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  const cleanup = new AbortController();
  let frame = 0;
  let visible = true;
  function scrollPhase() {
    frame = 0;
    if (!visible || preference.matches) return;
    const travel = Math.min(
      Math.max(0, -hero.getBoundingClientRect().top),
      hero.offsetHeight,
    );
    art.style.setProperty('--scroll-turn', (travel * 0.065).toFixed(2) + 'deg');
  }
  function updateMotion() {
    if (preference.matches) art.style.removeProperty('--scroll-turn');
    else scrollPhase();
  }
  const observe = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    updateMotion();
  });
  observe.observe(hero);
  const options = { signal: cleanup.signal };
  preference.addEventListener('change', updateMotion, options);
  window.addEventListener(
    'scroll',
    () => {
      if (!frame && visible && !preference.matches)
        frame = requestAnimationFrame(scrollPhase);
    },
    { ...options, passive: true },
  );
  updateMotion();
  const feature = main.querySelector('[data-landing-feature]');
  let expiryTimer;
  function showCurrent(events) {
    if (cleanup.signal.aborted) return;
    const active = document.activeElement;
    const focusedFeature = feature.contains(active);
    const focusedAgenda = output.contains(active);
    const oldHref = active?.getAttribute('href');
    const scheduled = upcoming(events);
    output.innerHTML = program(scheduled);
    const first = scheduled[0];
    feature.innerHTML = first
      ? '<a class="lp-feature-link" href="' +
        h(eventLink(first)) +
        '"><strong>' +
        h(first.title) +
        '</strong><small>' +
        h(eventTime(first)) +
        '</small></a>'
      : '';
    if (focusedFeature || focusedAgenda) {
      const next = [...output.querySelectorAll('a')].find(
        (link) => link.getAttribute('href') === oldHref,
      );
      (
        (focusedFeature && feature.firstElementChild) ||
        next ||
        output.querySelector('a')
      )?.focus({ preventScroll: true });
    }
    clearTimeout(expiryTimer);
    if (scheduled.length) {
      const nextEnd = Math.min(
        ...scheduled.map((e) => Date.parse(e.ends_at || e.starts_at)),
      );
      expiryTimer = setTimeout(
        () => showCurrent(events),
        Math.min(2147483647, Math.max(0, nextEnd - Date.now())),
      );
    }
  }
  async function refresh() {
    output.setAttribute('aria-busy', 'true');
    try {
      const result = await readEvents();
      showCurrent(result.events);
    } catch {
      if (
        !cleanup.signal.aborted &&
        !output.querySelector('[data-agenda-retry]')
      ) {
        output.innerHTML =
          '<p>Upcoming events could not load.</p><button class="lp-secondary" data-agenda-retry type="button">Try again</button>';
      }
    } finally {
      if (!cleanup.signal.aborted) output.removeAttribute('aria-busy');
    }
  }
  output.addEventListener(
    'click',
    (e) => {
      if (
        e.target.closest('[data-agenda-retry]') &&
        !output.hasAttribute('aria-busy')
      )
        void refresh();
    },
    options,
  );
  void refresh();
  return () => {
    cleanup.abort();
    clearTimeout(expiryTimer);
    observe.disconnect();
    cancelAnimationFrame(frame);
  };
}
