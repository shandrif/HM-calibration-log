/**
 * Taps with gloves. Staff wear gloves, and a gloved tap often lasts long or moves a few pixels; iPad Safari then
 * sometimes fires no click at all, so the button seems dead. When a touch starts and ends on the same button and the
 * browser has not sent a click shortly after, the button is clicked here instead. Each tap activates the button once:
 * a late click from the browser after ours is dropped.
 */
const WAIT_MS = 180; // the browser's own click normally comes within a few ms of lifting the finger
const MOVE_PX = 24; // moved further: a scroll or a swipe, not a tap
const LONG_MS = 2000; // held longer: not a tap

let down: { btn: HTMLButtonElement; id: number; x: number; y: number; t: number } | null = null;
let pending: { btn: HTMLButtonElement; timer: number } | null = null;
let synthetic: { btn: HTMLButtonElement; until: number } | null = null;

const buttonAt = (el: EventTarget | null) => (el instanceof Element ? el.closest('button') : null);

export function installTapFix() {
  if (typeof window === 'undefined' || !('PointerEvent' in window)) return;

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse') return;
      const btn = buttonAt(e.target);
      down = btn && !btn.disabled ? { btn, id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() } : null;
    },
    { capture: true, passive: true },
  );
  window.addEventListener('pointercancel', () => (down = null), { capture: true, passive: true });
  window.addEventListener(
    'pointerup',
    (e) => {
      const d = down;
      down = null;
      if (!d || e.pointerId !== d.id) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > MOVE_PX || performance.now() - d.t > LONG_MS) return;
      // the finger must still be on the same button when lifted
      if (buttonAt(document.elementFromPoint(e.clientX, e.clientY)) !== d.btn) return;
      const btn = d.btn;
      if (pending) clearTimeout(pending.timer);
      pending = {
        btn,
        timer: window.setTimeout(() => {
          pending = null;
          if (!btn.isConnected || btn.disabled) return;
          synthetic = { btn, until: performance.now() + 1000 };
          btn.click();
        }, WAIT_MS),
      };
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    'click',
    (e) => {
      const btn = buttonAt(e.target);
      if (!btn) return;
      // the browser clicked by itself: nothing to do
      if (pending && pending.btn === btn && e.isTrusted) {
        clearTimeout(pending.timer);
        pending = null;
        return;
      }
      // a late browser click right after ours: drop it, so one tap never acts twice
      if (synthetic && synthetic.btn === btn && e.isTrusted && performance.now() < synthetic.until) {
        synthetic = null;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    { capture: true },
  );
}
