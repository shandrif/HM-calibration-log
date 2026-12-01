import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

/* Meniscus: a liquid bottom tab bar, by codeandchill (https://21st.dev/@codeandchill/components/meniscus-liquid-tab-bar).
   The bar's top edge is a liquid surface: the selected tab is a bead the surface dips beneath. The dip is one
   parametric socket cut into a single SVG path, so it leans into the direction of travel and stretches with speed.
   One critically damped spring drives it (no overshoot). You can also drag the bead along the bar.
   Adapted for this app: Tailwind classes became the plain CSS in styles.css (.mn-*), a warm palette, an optional
   badge per tab (used for the live status of the Board tab), and the bar is always laid out left to right. */

export type MeniscusItem = {
  label: string;
  /** 24x24 stroke icon (the children of the svg) */
  icon: ReactNode;
  /** Bead colour while this tab is selected */
  accent: string;
  /** Small marker on the tab: a number (expired items) or just a coloured dot */
  badge?: { n?: number; color: string };
};

const PALETTE = {
  dark: {
    plateHi: '#27242a',
    plateLo: '#151317',
    rim: '#ffffff',
    rimHi: 0.24,
    rimLo: 0.04,
    iconOff: '#9b948c',
    iconOn: '#1c1917',
    shadow: 'rgba(0,0,0,.5)',
    cast: 'rgba(0,0,0,.7)',
  },
  light: {
    plateHi: '#ffffff',
    plateLo: '#f2ece3',
    rim: '#ffffff',
    rimHi: 1,
    rimLo: 0.5,
    iconOff: '#6f6a64',
    iconOn: '#1c1917',
    shadow: 'rgba(28,25,23,.14)',
    cast: 'rgba(28,25,23,.22)',
  },
} as const;

export type MeniscusTabBarProps = {
  items: MeniscusItem[];
  /** Selected index (controlled). */
  value?: number;
  defaultValue?: number;
  onChange?: (index: number) => void;
  theme?: 'dark' | 'light';
  /** Spring stiffness for a tap; lower is slower */
  stiffness?: number;
  /** How much the surface leans and stretches with speed, 0-1.5 */
  liquid?: number;
  /** Bar height in px */
  height?: number;
  ariaLabel?: string;
  className?: string;
};

type Geo = { W: number; H: number; R: number; D: number; RB: number; S: number; slots: number[]; span: number };

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (t: number) => t * t * (3 - 2 * t);
// Half-width of a socket built from a shoulder of radius s tangent to the top
// edge and a bowl of radius rb centred at (., by): external tangency.
const reach = (s: number, rb: number, by: number) => Math.sqrt(Math.max((s + rb) ** 2 - (s - by) ** 2, 1));

const hexRgb = (s: string): [number, number, number] => {
  const h = s.trim().replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mixRgb = (a: number[], b: number[], t: number) =>
  `${Math.round(a[0] + (b[0] - a[0]) * t)} ${Math.round(a[1] + (b[1] - a[1]) * t)} ${Math.round(a[2] + (b[2] - a[2]) * t)}`;

/* One closed path. Along the top edge the flat run is interrupted by a socket
   of three tangent arcs: a convex shoulder down, a concave bowl that wraps the
   bead, and a shoulder back up. The two shoulder radii are independent; that
   is where the liquid lives. */
function socketPath(g: Geo, bx: number, rb: number, sL: number, sR: number) {
  const { W, H, R } = g;
  const by = 0;
  const wing = (s: number, side: number) => {
    const L = s + rb;
    const sx = bx + side * reach(s, rb, by);
    return { sx, tx: sx + ((bx - sx) / L) * s, ty: s + ((by - s) / L) * s };
  };
  const A = wing(sL, -1);
  const B = wing(sR, 1);
  const a0 = Math.atan2(A.ty - by, A.tx - bx);
  const a1 = Math.atan2(B.ty - by, B.tx - bx);
  let sweep = ((a0 - a1) * 180) / Math.PI;
  while (sweep < 0) sweep += 360;
  const large = sweep > 180 ? 1 : 0;
  const n = (v: number) => v.toFixed(2);
  return (
    `M0 ${n(R)}A${n(R)} ${n(R)} 0 0 1 ${n(R)} 0` +
    `L${n(clamp(A.sx, R, W - R))} 0` +
    `A${n(sL)} ${n(sL)} 0 0 1 ${n(A.tx)} ${n(A.ty)}` +
    `A${n(rb)} ${n(rb)} 0 ${large} 0 ${n(B.tx)} ${n(B.ty)}` +
    `A${n(sR)} ${n(sR)} 0 0 1 ${n(clamp(B.sx, R, W - R))} 0` +
    `L${n(W - R)} 0A${n(R)} ${n(R)} 0 0 1 ${n(W)} ${n(R)}` +
    `L${n(W)} ${n(H - R)}A${n(R)} ${n(R)} 0 0 1 ${n(W - R)} ${n(H)}` +
    `L${n(R)} ${n(H)}A${n(R)} ${n(R)} 0 0 1 0 ${n(H - R)}Z`
  );
}

export default function MeniscusTabBar({
  items,
  value,
  defaultValue = 0,
  onChange,
  theme = 'dark',
  stiffness = 140,
  liquid = 1,
  height = 78,
  ariaLabel = 'Sections',
  className = '',
}: MeniscusTabBarProps) {
  const pal = PALETTE[theme];
  const uid = useId().replace(/:/g, '');
  const [inner, setInner] = useState(defaultValue);
  const current = clamp(value ?? inner, 0, items.length - 1);
  const [ready, setReady] = useState(false);

  const dockRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const beadRef = useRef<HTMLSpanElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Mutable animation state lives in refs: the spring runs outside React.
  const geo = useRef<Geo>({ W: 0, H: 0, R: 17, D: 56, RB: 34, S: 12, slots: [], span: 80 });
  const sim = useRef({ x: 0, v: 0, target: 0, dragging: false, raf: 0, last: 0 });
  const drag = useRef({ pid: -1, startX: 0, suppress: false });
  const accents = useRef<number[][]>([]);
  accents.current = items.map((it) => hexRgb(it.accent));
  const opts = useRef({ stiffness, liquid });
  opts.current = { stiffness, liquid };

  const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const paint = useCallback(() => {
    const g = geo.current;
    const s = sim.current;
    const path = pathRef.current;
    const bead = beadRef.current;
    const dock = dockRef.current;
    if (!path || !bead || !dock || !g.slots.length) return;

    // q = signed speed, -1..1. The trailing shoulder draws out long, the
    // leading one tightens, so the socket smears behind the weight in it.
    const q = clamp(s.v / 1100, -1, 1) * (s.dragging ? 0.5 : 1) * opts.current.liquid;
    const mag = Math.abs(q);
    const sL = clamp(g.S * (1 + 0.06 * mag + 0.4 * q), g.S * 0.55, g.S * 2.1);
    const sR = clamp(g.S * (1 + 0.06 * mag - 0.4 * q), g.S * 0.55, g.S * 2.1);
    path.setAttribute('d', socketPath(g, s.x, g.RB, sL, sR));

    // Volume-preserving squash along the travel.
    const sx = 1 + 0.06 * Math.min(mag, 1);
    bead.style.transform = `translate3d(${s.x.toFixed(2)}px,0,0) scale(${sx.toFixed(3)},${(1 / sx).toFixed(3)})`;

    // Icons rise into the bead as it passes over them.
    let near = 0;
    let nd = Infinity;
    g.slots.forEach((slot, i) => {
      const dx = Math.abs(s.x - slot);
      if (dx < nd) {
        nd = dx;
        near = i;
      }
      tabRefs.current[i]?.style.setProperty('--mn-t', smooth(clamp(1 - dx / (g.span * 0.55), 0, 1)).toFixed(3));
    });
    const side = s.x >= g.slots[near] ? 1 : -1;
    const other = clamp(near + side, 0, g.slots.length - 1);
    const t = other === near ? 0 : clamp(Math.abs(s.x - g.slots[near]) / g.span, 0, 1);
    const ac = accents.current;
    if (ac[near] && ac[other]) dock.style.setProperty('--mn-glow', mixRgb(ac[near], ac[other], t));
  }, []);

  const loop = useCallback(
    (now: number) => {
      const s = sim.current;
      s.raf = 0;
      const dt = Math.min((now - s.last) / 1000, 1 / 30);
      s.last = now;
      // Critically damped (zeta = 1): it arrives without overshoot or wobble.
      const K = s.dragging ? 900 : opts.current.stiffness;
      const C = 2 * Math.sqrt(K);
      let step = dt;
      while (step > 0) {
        const h = Math.min(step, 1 / 240);
        s.v += (-K * (s.x - s.target) - C * s.v) * h;
        s.x += s.v * h;
        step -= h;
      }
      if (Math.abs(s.x - s.target) > 0.05 || Math.abs(s.v) > 0.6 || s.dragging) {
        paint();
        s.raf = requestAnimationFrame(loop);
      } else {
        s.x = s.target;
        s.v = 0;
        paint();
      }
    },
    [paint],
  );

  const run = useCallback(() => {
    const s = sim.current;
    if (s.raf) return;
    s.last = performance.now();
    s.raf = requestAnimationFrame(loop);
  }, [loop]);

  const jumpTo = useCallback(
    (to: number, animate: boolean) => {
      const s = sim.current;
      s.target = to;
      if (!animate || (reduced() && !s.dragging)) {
        s.x = to;
        s.v = 0;
        paint();
        return;
      }
      run();
    },
    [paint, run],
  );

  // Every dimension is derived from the measured bar.
  const measure = useCallback(() => {
    const dock = dockRef.current;
    if (!dock) return false;
    const r = dock.getBoundingClientRect();
    const W = Math.round(r.width);
    const H = Math.round(r.height);
    if (W < 40 || H < 30) return false;
    const g = geo.current;
    g.slots = tabRefs.current.map((t) => {
      if (!t) return 0;
      const b = t.getBoundingClientRect();
      return b.left - r.left + b.width / 2;
    });
    g.span = g.slots.length > 1 ? g.slots[1] - g.slots[0] : W;
    g.W = W;
    g.H = H;
    g.R = clamp(H * 0.2, 13, 20);
    let D = Math.min(H * 0.68, g.span * 0.78);
    const room = g.slots[0] - g.R - 6;
    for (let i = 0; i < 3; i++) {
      const hw = reach(D * 0.22, D / 2 + 6, 0);
      if (hw <= room) break;
      D *= room / hw;
    }
    g.D = Math.max(Math.round(D), 30);
    g.S = g.D * 0.22;
    g.RB = g.D / 2 + 6;
    svgRef.current?.setAttribute('viewBox', `0 0 ${W} ${H}`);
    dock.style.setProperty('--mn-bead', `${g.D}px`);
    dock.style.setProperty('--mn-rise', `${(H / 2).toFixed(1)}px`);
    dock.style.setProperty('--mn-r', `${g.R.toFixed(1)}px`);
    return true;
  }, []);

  const currentRef = useRef(current);
  currentRef.current = current;

  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const layout = () => {
      if (!measure()) return;
      const s = sim.current;
      if (s.raf) cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.x = s.target = geo.current.slots[currentRef.current];
      s.v = 0;
      paint();
      setReady(true);
    };
    layout();
    const ro = new ResizeObserver(layout);
    ro.observe(dock);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(sim.current.raf);
      sim.current.raf = 0;
    };
  }, [measure, paint, items.length]);

  // Follow the selected index (internal or controlled) with the spring.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const slot = geo.current.slots[current];
    if (slot !== undefined) jumpTo(slot, true);
  }, [current, jumpTo]);

  // The bead colour follows the selected tab (and its live colour, e.g. the Board status) when nothing is moving.
  useEffect(() => {
    const s = sim.current;
    if (!s.raf && !s.dragging) paint();
  }, [items, paint]);

  const select = (i: number, focus = false) => {
    const n = (i + items.length) % items.length;
    if (value === undefined) setInner(n);
    onChange?.(n);
    if (n === current) jumpTo(geo.current.slots[n], true);
    if (focus) tabRefs.current[n]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
    let next: number | null = null;
    if (step) next = current + step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next === null) return;
    e.preventDefault();
    select(next, true);
  };

  // Drag the bead: the surface follows the finger and snaps on release.
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    drag.current = { pid: e.pointerId, startX: e.clientX, suppress: false };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    const s = sim.current;
    const dock = dockRef.current;
    if (e.pointerId !== d.pid || !dock) return;
    if (!s.dragging && Math.abs(e.clientX - d.startX) < 7) return;
    if (!s.dragging) {
      s.dragging = true;
      d.suppress = true;
      dock.dataset.dragging = '';
      dock.setPointerCapture(d.pid);
    }
    e.preventDefault();
    const g = geo.current;
    s.target = clamp(e.clientX - dock.getBoundingClientRect().left, g.slots[0], g.slots[g.slots.length - 1]);
    run();
  };
  const release = (e: ReactPointerEvent) => {
    const d = drag.current;
    const s = sim.current;
    if (e.pointerId !== d.pid) return;
    d.pid = -1;
    if (!s.dragging) return;
    s.dragging = false;
    delete dockRef.current?.dataset.dragging;
    let near = 0;
    let nd = Infinity;
    geo.current.slots.forEach((slot, i) => {
      const dist = Math.abs(s.target - slot);
      if (dist < nd) {
        nd = dist;
        near = i;
      }
    });
    select(near);
    setTimeout(() => {
      drag.current.suppress = false;
    }, 0);
  };

  return (
    <div
      ref={dockRef}
      className={`mn-dock ${className}`}
      style={{ height, touchAction: 'pan-y', WebkitTapHighlightColor: 'transparent' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
    >
      {/* Ground shadow, kept under the bar's lower half so the socket never shows it */}
      <span
        aria-hidden
        className="mn-ground"
        style={{
          inset: '46% 7% 6% 7%',
          background: pal.plateLo,
          boxShadow: `0 10px 22px -8px ${pal.cast}, 0 32px 56px -20px ${pal.cast}`,
        }}
      />

      <svg ref={svgRef} aria-hidden focusable="false" preserveAspectRatio="none" className="mn-svg" style={{ filter: `drop-shadow(0 6px 14px ${pal.shadow})` }}>
        <defs>
          <linearGradient id={`mn-plate-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={pal.plateHi} />
            <stop offset="1" stopColor={pal.plateLo} />
          </linearGradient>
          <linearGradient id={`mn-rim-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={pal.rim} stopOpacity={pal.rimHi} />
            <stop offset="1" stopColor={pal.rim} stopOpacity={pal.rimLo} />
          </linearGradient>
        </defs>
        <path ref={pathRef} fill={`url(#mn-plate-${uid})`} stroke={`url(#mn-rim-${uid})`} strokeWidth={1} />
      </svg>

      <span
        ref={beadRef}
        aria-hidden
        className="mn-bead"
        style={{
          width: 'var(--mn-bead)',
          height: 'var(--mn-bead)',
          margin: 'calc(var(--mn-bead) / -2) 0 0 calc(var(--mn-bead) / -2)',
          opacity: ready ? 1 : 0,
          transition: 'opacity .3s ease',
          willChange: 'transform',
        }}
      />

      <div role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown} className="mn-tabs" style={{ paddingInline: 'clamp(26px, 10.5%, 54px)' }}>
        {items.map((it, i) => (
          <button
            key={i}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            aria-selected={i === current}
            tabIndex={i === current ? 0 : -1}
            onClick={() => {
              if (!drag.current.suppress) select(i);
            }}
            className="mn-tab"
            style={{ ['--mn-ring' as string]: it.accent }}
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              className="mn-icon"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ color: `color-mix(in srgb, ${pal.iconOff} calc((1 - var(--mn-t)) * 100%), ${pal.iconOn})` }}
            >
              {it.icon}
            </svg>
            {it.badge && (
              <span className="mn-badge" data-dot={it.badge.n === undefined || undefined} style={{ background: it.badge.color }}>
                {it.badge.n}
              </span>
            )}
            <span className="mn-label" style={{ color: theme === 'dark' ? it.accent : pal.iconOn }}>
              {it.label}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
