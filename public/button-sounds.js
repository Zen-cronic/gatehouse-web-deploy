const controls = 'button, a[href], input[type="button"], input[type="submit"], input[type="reset"], [role="button"]';

export function installButtonSounds(doc, win) {
  if (typeof win.Audio !== 'function') return;
  const takes = [];
  let last = -1;
  let active;

  doc.addEventListener('click', event => {
    if (!event.isTrusted || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const control = event.target.closest?.(controls);
    if (!control || control.matches(':disabled, [aria-disabled="true"]')) return;

    // A confirmed click covers mouse, touch and native keyboard activation.
    // Neither pointerdown nor focus implies that a user completed a gesture.
    const index = last < 0
      ? Math.floor(Math.random() * 7)
      : (last + 1 + Math.floor(Math.random() * 6)) % 7;
    last = index;
    active?.pause();
    active = takes[index] ??= new win.Audio('/button-sounds/hi75-soft-' + (index + 1) + '.mp3');
    active.currentTime = 0;
    active.play().catch(() => {});
  }, true);
}

if (typeof document !== 'undefined') installButtonSounds(document, window);
