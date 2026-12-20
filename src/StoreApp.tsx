import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { toast } from 'sonner';
import { type Batch, type BeanBatch, type Check, type Bean, type Down, openDown, wasOff, isNA, beanUnused, bagExpired, GRIND_BEANS, type StoreInfo, type BeanKey, slotsFor, DISCARD_QUICK_ML, MAX_THROWN, DOSE_TENTHS_G, thrownTenths, beanOf, BEAN_KEYS, normalizeBatch, batchCodeDay, canScanBag, dripTenths, isIcedSlot, espressoLifeH, tanksFor, tankList, type Water, shiftOf, isTraining } from '../shared/config';
import { api, ApiError, onOtherTabChange } from './lib/api';
import { useI18n, fmt, slotLabel } from './lib/i18n';
import { useNow, setServerNow, nowMs, clock, dayKey, countdown, shortDuration, addDays, formatDay, TZ_OFFSET_MIN } from './lib/time';
import { useWakeLock } from './lib/wakelock';
import { unlockAudio, startAlarm, stopAlarm, onSoundBlocked, resumeAlarmIfNeeded, expiredClip, soonClip, announceSoon } from './lib/sound';
import { haptic } from './lib/haptics';
import { slotView, loadAcks, saveAcks, ls, lsSet, tankOf, type SlotView, type TankView } from './lib/board';
import { Tile } from './components/Tile';
import { Grams } from './components/Grams';
import { Sheet } from './components/Sheet';
import { DatePanel } from './components/DatePanel';
import { ScanCamera } from './components/ScanCamera';
import { readLabelBox, warmLabelReader } from './lib/labelOcr';
import { DoseStepper } from './components/DoseStepper';
import { Logo } from './components/Logo';
import { IconBoard, IconLog, IconMore, IconBell, IconPlus, IconUser, IconMinus, IconChevron, IconVolume, IconCamera } from './components/Icons';
import { LoginView } from './components/LoginView';
import { LogView } from './components/LogView';
import { GrindCard, GrindSheet, type CheckInput } from './components/GrindCheck';
import { WaterCell, WaterSheet } from './components/WaterTds';
import { MoreView, VOICE_TEST_STORES } from './components/MoreView';
import MeniscusTabBar from './components/MeniscusTabBar';

type Tab = 'board' | 'log' | 'more';
const TAB_ORDER: Tab[] = ['board', 'log', 'more'];
/** Sideways slide in the direction of travel; the old tab leaves fast so the new one feels instant. */
const TAB_VARIANTS = {
  enter: (d: number) => ({ opacity: 0, x: d * 40 }),
  center: { opacity: 1, x: 0, transition: { duration: 0.3, ease: [0.23, 1, 0.32, 1] as [number, number, number, number] } },
  exit: (d: number) => ({ opacity: 0, x: d * -24, transition: { duration: 0.12, ease: [0.4, 0, 1, 1] as [number, number, number, number] } }),
};

/** Light or dark, following the device (and the data-theme override the stylesheet understands). */
function useDarkTheme() {
  const read = () => {
    const t = document.documentElement.dataset.theme;
    if (t === 'light') return false;
    if (t === 'dark') return true;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  };
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(read());
    mq.addEventListener('change', on);
    const mo = new MutationObserver(on);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      mq.removeEventListener('change', on);
      mo.disconnect();
    };
  }, []);
  return dark;
}

/** Tab icons for the Meniscus bar (the same drawings as IconBoard, IconLog and IconMore). */
const MN_ICONS: Record<Tab, React.ReactNode> = {
  board: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </>
  ),
  log: (
    <>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="3.5" cy="6" r="1" />
      <circle cx="3.5" cy="12" r="1" />
      <circle cx="3.5" cy="18" r="1" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </>
  ),
};

export function StoreApp() {
  const { t, lang } = useI18n();
  const [status, setStatus] = useState<'loading' | 'signedOut' | 'ready'>('loading');
  const [store, setStore] = useState<StoreInfo | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [checks, setChecks] = useState<Check[]>([]);
  const [downs, setDowns] = useState<Down[]>([]);
  const [water, setWater] = useState<Water[] | undefined>(undefined);
  const [vapid, setVapid] = useState('');
  const [gated, setGated] = useState(false);
  const [tab, setTab] = useState<Tab>('board');

  const load = useCallback(async () => {
    try {
      const s = await api.state();
      setServerNow(s.now);
      setStore(s.store);
      setBatches(s.batches);
      setChecks(s.checks ?? []);
      setDowns(s.downs ?? []);
      setWater(s.water);
      setVapid(s.vapid);
      setStatus('ready');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setStatus('signedOut');
      else if (status === 'loading') setStatus('signedOut');
    }
  }, [status]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync without polling hard: on returning to the page, and every 10 minutes while visible.
  useEffect(() => {
    if (status !== 'ready') return;
    const onVis = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVis);
    const iv = window.setInterval(() => document.visibilityState === 'visible' && void load(), 10 * 60 * 1000);
    const offTabs = onOtherTabChange(() => void load());
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      clearInterval(iv);
      offTabs();
    };
  }, [status, load]);

  const onAuthError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        toast.error(t.signedOut);
        setStatus('signedOut');
        return true;
      }
      return false;
    },
    [t],
  );

  if (status === 'loading') return <div className="splash"><Logo size={56} /></div>;
  if (status === 'signedOut' || !store)
    return (
      <LoginView
        onDone={() => {
          setGated(true);
          unlockAudio();
          void load();
        }}
      />
    );

  return (
    <>
      <AnimatePresence>
        {!gated && (
          <motion.button
            className="gate"
            key="gate"
            initial={{ opacity: 1 }}
            exit={{ opacity: 0, filter: 'blur(4px)' }}
            transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
            onClick={() => {
              unlockAudio();
              setGated(true);
            }}
          >
            <span className="liquid-blob" aria-hidden />
            <Logo size={72} />
            <div className="gate-store">{lang === 'ar' && store.name_ar ? store.name_ar : store.name}</div>
            <div className="gate-cta">{t.tapToBegin}</div>
            <div className="gate-hint">{t.gateHint}</div>
          </motion.button>
        )}
      </AnimatePresence>
      <Shell
        store={store}
        setStore={setStore}
        batches={batches}
        setBatches={setBatches}
        checks={checks}
        setChecks={setChecks}
        water={water}
        setWater={setWater}
        downs={downs}
        setDowns={setDowns}
        vapid={vapid}
        gated={gated}
        tab={tab}
        setTab={setTab}
        onAuthError={onAuthError}
        reload={load}
        onSignOut={async () => {
          await api.logout().catch(() => {});
          setStatus('signedOut');
          setStore(null);
        }}
      />
    </>
  );
}

interface ShellProps {
  store: StoreInfo;
  setStore: (s: StoreInfo) => void;
  batches: Batch[];
  setBatches: React.Dispatch<React.SetStateAction<Batch[]>>;
  checks: Check[];
  setChecks: React.Dispatch<React.SetStateAction<Check[]>>;
  water?: Water[];
  setWater: React.Dispatch<React.SetStateAction<Water[] | undefined>>;
  downs: Down[];
  setDowns: React.Dispatch<React.SetStateAction<Down[]>>;
  vapid: string;
  gated: boolean;
  tab: Tab;
  setTab: (t: Tab) => void;
  onAuthError: (e: unknown) => boolean;
  reload: () => Promise<void>;
  onSignOut: () => void;
}

function Shell({ store, setStore, batches, setBatches, checks, setChecks, water, setWater, downs, setDowns, vapid, gated, tab, setTab, onAuthError, reload, onSignOut }: ShellProps) {
  const { t, lang, setLang } = useI18n();
  // tab order decides the slide direction (Board → Log → More)
  const [tabDir, setTabDir] = useState<1 | -1>(1);
  const goTab = (k: Tab) => {
    if (k === tab) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      document.querySelector('.main > div')?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setTabDir(TAB_ORDER.indexOf(k) > TAB_ORDER.indexOf(tab) ? 1 : -1);
    haptic(8);
    setTab(k);
  };
  const now = useNow();
  // location is not used: nothing is asked of the device
  const geo = { fix: { current: undefined }, status: 'off' as const };
  const awake = useWakeLock(gated);
  // Several people can be on shift; each log records who actually did it.
  const [shift, setShiftState] = useState<string[]>(() => {
    try {
      const s = JSON.parse(ls('hm_shift', '[]'));
      if (Array.isArray(s) && s.length) return s.map(String);
    } catch {
      /* ignore */
    }
    const legacy = ls('hm_staff');
    return legacy ? [legacy] : [];
  });
  const [lastBy, setLastByState] = useState(() => ls('hm_last_by'));
  const [whoSheet, setWhoSheet] = useState<null | { label: string; then: (name: string) => void }>(null);
  const [acks, setAcks] = useState(loadAcks);
  const [busySlot, setBusySlot] = useState<string | null>(null);

  // sheets
  const [staffSheet, setStaffSheet] = useState<null | { then?: (name: string) => void }>(null);
  const [espressoSheet, setEspressoSheet] = useState<null | { slot: string; d1: number; d2: number; w1: number; w2: number; by: string }>(null);
  const [discardSheet, setDiscardSheet] = useState<null | { id: string; day: string; label: string; iced: boolean }>(null);
  const [resetSheet, setResetSheet] = useState<null | { batches: Batch[]; pick?: string }>(null);
  const [tankSheet, setTankSheet] = useState<null | { view: SlotView }>(null);
  const [grindSheet, setGrindSheet] = useState<null | { bean: Bean }>(null);
  const [waterSheet, setWaterSheet] = useState(false);
  const onShift = useMemo(() => shift.filter((n) => store.staff.includes(n)), [shift, store.staff]);
  const setShift = (names: string[]) => {
    setShiftState(names);
    lsSet('hm_shift', JSON.stringify(names));
  };
  const toggleShift = (n: string) => setShift(shift.includes(n) ? shift.filter((x) => x !== n) : [...shift, n]);
  const addToShift = (n: string) => !shift.includes(n) && setShift([...shift, n]);
  const setLastBy = (n: string) => {
    setLastByState(n);
    lsSet('hm_last_by', n);
  };
  // most recent person first in pickers
  const shiftOrdered = useMemo(() => (lastBy && onShift.includes(lastBy) ? [lastBy, ...onShift.filter((n) => n !== lastBy)] : onShift), [onShift, lastBy]);

  const slots = useMemo(() => slotsFor(store.espresso_mode), [store.espresso_mode]);
  // TEMPORARY (Aqiq only): test countdowns that live on this device only, to hear the warning and the alarm
  const [testBatches, setTestBatches] = useState<Batch[]>([]);
  const boardBatches = useMemo(() => (testBatches.length ? [...batches, ...testBatches] : batches), [batches, testBatches]);
  const views = useMemo(() => slots.map((d) => slotView(d, boardBatches, now, tankList(store.tanks, d.slot))), [slots, boardBatches, now, store.tanks]);
  const multiTank = (v: SlotView) => v.def.kind === 'drip' && tanksFor(store.tanks, v.def.slot) > 1;

  // ---------------------------------------------------------------- alarm
  const alarming = useMemo(
    () =>
      views.flatMap((v) =>
        v.tanks
          // a machine that is off (or was off when the batch ran out) stays silent
          .filter((tk) => tk.phase === 'expired' && tk.current && !acks.has(tk.current.id) && now - tk.current.x < 6 * 3600 * 1000)
          .filter((tk) => !openDown(downs, v.def.slot) && !wasOff(downs, v.def.slot, tk.current!.x) && !isNA(store.na, v.def.slot))
          .map((tk) => ({ v, tk })),
      ),
    [views, acks, now, downs, store.na],
  );
  // The Board tab carries a live ring: the most urgent timer (expired count when something has expired)
  const dock = useMemo(() => {
    if (alarming.length) return { state: 'expired' as const, p: 1, n: alarming.length };
    let best: TankView | null = null;
    for (const v of views) {
      if (isNA(store.na, v.def.slot) || openDown(downs, v.def.slot)) continue;
      for (const tk of v.tanks) {
        if (tk.current && (tk.phase === 'brewing' || tk.phase === 'fresh' || tk.phase === 'soon') && (!best || tk.remaining < best.remaining)) best = tk;
      }
    }
    return best ? { state: (best.phase === 'soon' ? 'soon' : 'running') as 'soon' | 'running', p: Math.min(1, Math.max(0, best.phase === 'brewing' ? best.progress : 1 - best.progress)), n: 0 } : null;
  }, [alarming.length, views, store.na, downs]);
  const dark = useDarkTheme();
  // the bar is always laid out left to right; for Arabic the order is mirrored so Board stays on the reading start side
  const mnOrder: Tab[] = lang === 'ar' ? ['more', 'log', 'board'] : ['board', 'log', 'more'];
  // Sound needs a tap before browsers allow it: unlock on every tap anywhere (sign-in, gate, tiles…).
  useEffect(() => {
    const onTap = () => unlockAudio();
    const onVis = () => document.visibilityState === 'visible' && resumeAlarmIfNeeded();
    window.addEventListener('pointerdown', onTap, true);
    window.addEventListener('keydown', onTap, true);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pointerdown', onTap, true);
      window.removeEventListener('keydown', onTap, true);
      document.removeEventListener('visibilitychange', onVis);
      stopAlarm();
    };
  }, []);
  const [soundBlocked, setSoundBlocked] = useState(false);
  useEffect(() => onSoundBlocked(setSoundBlocked), []);
  // Start even before the "Tap to begin" screen is dismissed: if the browser blocks it,
  // the next tap anywhere starts it.
  // one spoken announcement per expired item (tank number only when the store has several tanks)
  // An expired item may already have been handled on another tablet or phone. While the alarm sounds,
  // check with the server right away and then every minute (also when this tab is in the background),
  // so the voice stops within a minute instead of going on until the 10-minute refresh.
  const alarmOn = alarming.length > 0;
  useEffect(() => {
    if (!alarmOn) return;
    void reload();
    const iv = window.setInterval(() => void reload(), 60 * 1000);
    return () => clearInterval(iv);
  }, [alarmOn, reload]);
  const alarmClipsKey = alarming.map(({ v, tk }) => expiredClip(v.def.slot, multiTank(v) ? tk.tank : null)).join(',');
  useEffect(() => {
    if (alarmClipsKey) startAlarm(alarmClipsKey.split(','));
    else stopAlarm();
  }, [alarmClipsKey]);

  const [stackOpen, setStackOpen] = useState(false);
  useEffect(() => {
    if (alarming.length < 2) setStackOpen(false);
  }, [alarming.length]);
  const alarmName = (v: SlotView, tk: TankView) => {
    const l = slotLabel(t, v.def.slot);
    const name = v.def.group === 'espresso' ? l.group + ' ' + l.item : l.group + ' · ' + l.item;
    return multiTank(v) ? `${name} (${t.tank} ${tk.tank})` : name;
  };
  const ackOne = (id: string) => {
    haptic(20);
    const next = new Set(acks);
    next.add(id);
    setAcks(next);
    saveAcks(next);
  };
  const ackAll = () => {
    haptic(20);
    const next = new Set(acks);
    alarming.forEach(({ tk }) => tk.current && next.add(tk.current.id));
    setAcks(next);
    saveAcks(next);
  };

  // a drip batch that finished brewing is shown on screen only: no sound, so staff only hear the app
  // for the 5-minute warning and for a real expiry
  const prevPhases = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const v of views) {
      const prev = prevPhases.current[v.def.slot];
      if (prev && prev !== v.phase && gated) {
        if (prev === 'brewing' && v.phase === 'fresh' && v.def.kind === 'drip') {
          toast.success(`${slotLabel(t, v.def.slot).group} · ${slotLabel(t, v.def.slot).item} — ${t.readyAt}`);
        }
      }
      prevPhases.current[v.def.slot] = v.phase;
    }
  }, [views, gated, t]);

  // 5 minutes before an item expires it is announced once by voice (each tank on its own)
  const prevTanks = useRef<Record<string, string>>({});
  useEffect(() => {
    const due: string[] = [];
    for (const v of views) {
      const quiet = isNA(store.na, v.def.slot) || openDown(downs, v.def.slot);
      for (const tk of v.tanks) {
        const key = `${v.def.slot}#${tk.tank}`;
        const id = tk.current?.id ?? '';
        const was = prevTanks.current[key];
        // only on the change to "5 minutes left" of the same batch, so opening the app late doesn't announce old news
        if (gated && !quiet && tk.phase === 'soon' && was && was !== `${id}:soon` && was.startsWith(`${id}:`)) due.push(soonClip(v.def.slot, multiTank(v) ? tk.tank : null));
        prevTanks.current[key] = `${id}:${tk.phase}`;
      }
    }
    if (due.length) announceSoon(due);
  }, [views, gated, store.na, downs]);

  // ---------------------------------------------------------------- actions
  const handleError = (e: unknown) => {
    if (onAuthError(e)) return;
    if (e instanceof ApiError) {
      if (e.code === 'offline') return toast.error(t.offline);
      if (e.code === 'not_available') return toast.error(t.notAvailable);
      if (e.code === 'bag_expired') return toast.error(t.alreadyExpired);
      if (e.code === 'exp_before_prod') return toast.error(t.expBeforeProd);
      if (e.code === 'prod_in_future') return toast.error(t.prodFuture);
      if (e.code === 'bad_dates') return toast.error(t.badDates);
    }
    toast.error(t.failed);
  };

  /** One person on shift → use them. Several → quick "who is doing this?" picker. Nobody → pick/add a name. */
  const withStaff = (label: string, fn: (name: string) => void) => {
    if (onShift.length === 1) fn(onShift[0]);
    else if (onShift.length > 1) setWhoSheet({ label, then: fn });
    else setStaffSheet({ then: fn });
  };

  const startBatch = async (view: SlotView, name: string, doses?: { d1: number; d2: number; w1?: number; w2?: number }, tank = 1) => {
    // the batch being replaced is the one in the same tank (espresso has a single "tank")
    const inTank = view.def.kind === 'drip' ? view.tanks.find((x) => x.tank === tank)?.current : view.current;
    const previous = inTank && nowMs() - inTank.t < 12 * 3600 * 1000 ? inTank : undefined;
    setBusySlot(view.def.slot);
    try {
      setLastBy(name);
      const res = await api.start({ slot: view.def.slot, staff: name, ...doses, ...(view.def.kind === 'drip' ? { k: tank } : {}), fix: geo.fix.current });
      setServerNow(res.now);
      setBatches((b) => [...b, res.batch]);
      haptic(15);
      if (doses) setStore({ ...store, last_doses: { ...store.last_doses, [view.def.slot]: [doses.d1, doses.d2] } });
      if (previous) {
        const acked = new Set(acks);
        acked.add(previous.id);
        setAcks(acked);
        saveAcks(acked);
      }
      if (view.def.kind === 'drip' && previous) {
        const l = slotLabel(t, view.def.slot);
        setDiscardSheet({ id: res.batch.id, day: res.day, iced: isIcedSlot(view.def.slot), label: `${l.group} · ${l.item}${multiTank(view) ? ` · ${t.tank} ${tank}` : ''}` });
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'bad_tank' && e.data.tanks && typeof e.data.tanks === 'object') {
        // tank settings were changed on another tablet: take the current ones and ask again
        setStore({ ...store, tanks: e.data.tanks as StoreInfo['tanks'] });
        toast.error(t.tanksChanged);
      } else handleError(e);
    } finally {
      setBusySlot(null);
    }
  };

  // ---------------------------------------------------------------- reset a tank to 00:00 (emptied)
  const [emptySheet, setEmptySheet] = useState<null | { view: SlotView; tank: number; batch: Batch }>(null);
  const tankName = (v: SlotView, tank: number) => `${itemName(v.def.slot)}${multiTank(v) ? ` · ${t.tank} ${tank}` : ''}`;
  const emptyTank = async () => {
    if (!emptySheet) return;
    const { view, tank, batch } = emptySheet;
    setEmptySheet(null);
    try {
      const day = dayKey(batch.t);
      const r = await api.emptyTank(batch.id, day);
      setBatches((all) => all.map((x) => (x.id === batch.id ? { ...x, e: r.e } : x)));
      const next = new Set(acks);
      next.add(batch.id);
      setAcks(next);
      saveAcks(next);
      haptic(15);
      // then: how much coffee was thrown from that tank (not asked again if it had already been reset)
      // (espresso waste is recorded as thrown shots instead)
      if (!r.already && view.def.kind === 'drip') setDiscardSheet({ id: batch.id, day, iced: isIcedSlot(view.def.slot), label: tankName(view, tank) });
      else toast.success(`↺ ${tankName(view, tank)} · 00:00`);
    } catch (e) {
      handleError(e);
    }
  };

  // ---------------------------------------------------------------- items not served here (N/A)
  const [naSheet, setNaSheet] = useState<null | { view: SlotView }>(null);
  const setNA = async (slot: string, na: boolean) => {
    setNaSheet(null);
    try {
      const r = await api.setNA(slot, na);
      setStore({ ...store, na: r.na });
      haptic(12);
    } catch (e) {
      handleError(e);
    }
  };

  // ---------------------------------------------------------------- bad shots thrown during service
  const [shotSheet, setShotSheet] = useState<null | { view: SlotView; batch: Batch; d1: number; d2: number }>(null);
  const saveShots = async () => {
    if (!shotSheet || shotSheet.d1 + shotSheet.d2 === 0) return;
    const { batch, d1, d2, view } = shotSheet;
    setShotSheet(null);
    setBusySlot(view.def.slot);
    try {
      const res = await api.shots(batch.id, dayKey(batch.t), d1, d2);
      setServerNow(res.now);
      setBatches((all) => all.map((x) => (x.id === batch.id ? res.batch : x)));
      haptic(15);
      toast.success(fmt(t.shotsSaved, { n: d1 + d2 }));
    } catch (e) {
      handleError(e);
    } finally {
      setBusySlot(null);
    }
  };

  // ---------------------------------------------------------------- machine off / on (cleaning)
  const [powerSheet, setPowerSheet] = useState<null | { view: SlotView }>(null);
  const itemName = (slot: string) => {
    const l = slotLabel(t, slot);
    return `${l.group} · ${l.item}`;
  };
  const onPower = (v: SlotView) => {
    const open = openDown(downs, v.def.slot);
    if (!open) return setPowerSheet({ view: v });
    withStaff(itemName(v.def.slot), async (name) => {
      setBusySlot(v.def.slot);
      try {
        const res = await api.machineOn(open.id, name, geo.fix.current);
        setServerNow(res.now);
        setDowns((all) => all.map((d) => (d.id === open.id ? res.down : d)));
        haptic(15);
        toast.success(fmt(t.onAgain, { item: itemName(v.def.slot), d: shortDuration(res.down.on! - res.down.off, t.min) }));
      } catch (e) {
        handleError(e);
      } finally {
        setBusySlot(null);
      }
    });
  };
  const turnOff = (v: SlotView) => {
    setPowerSheet(null);
    // turning a machine off for cleaning also stops any alarm that was already ringing for it
    const ringing = v.tanks.filter((tk) => tk.phase === 'expired' && tk.current).map((tk) => tk.current!.id);
    if (ringing.length) {
      const next = new Set(acks);
      ringing.forEach((id) => next.add(id));
      setAcks(next);
      saveAcks(next);
    }
    withStaff(itemName(v.def.slot), async (name) => {
      setBusySlot(v.def.slot);
      try {
        const res = await api.machineOff(v.def.slot, name, geo.fix.current);
        setServerNow(res.now);
        setDowns((all) => [...all.filter((d) => d.id !== res.down.id), res.down]);
        haptic(15);
      } catch (e) {
        handleError(e);
      } finally {
        setBusySlot(null);
      }
    });
  };

  // ---------------------------------------------------------------- grind & TDS check
  const saveCheck = async (v: CheckInput): Promise<Check | null> => {
    try {
      setLastBy(v.staff);
      const res = await api.saveCheck({ ...v, fix: geo.fix.current });
      setServerNow(res.now);
      setChecks((c) => [...c, res.check]);
      haptic(res.check.ok ? 15 : 60);
      return res.check;
    } catch (e) {
      handleError(e);
      return null;
    }
  };

  // ---------------------------------------------------------------- daily water TDS (test stores only)
  const saveWater = async (ppm: number, staff: string): Promise<Water | null> => {
    try {
      setLastBy(staff);
      const res = await api.saveWater(ppm, staff);
      setServerNow(res.now);
      setWater((w) => [...(w ?? []), res.water]);
      haptic(15);
      return res.water;
    } catch (e) {
      handleError(e);
      return null;
    }
  };

  // ---------------------------------------------------------------- bean batches
  const [beanSheet, setBeanSheet] = useState<null | { bean: BeanKey; then?: () => void; expired?: boolean }>(null);
  const [skippedBeans, setSkippedBeans] = useState<Set<BeanKey>>(new Set());
  /** First log of a bean with no batch number: ask once (can be skipped for this visit). */
  /** Before logging: an expired bag blocks until a new one is entered; a bag without batch or dates is asked for once. */
  const ensureBatch = (bean: BeanKey, cont: () => void) => {
    const bag = store.beans?.[bean];
    if (bagExpired(bag, dayKey(nowMs()))) return setBeanSheet({ bean, then: cont, expired: true });
    if ((bag?.cur && bag.exp) || skippedBeans.has(bean)) cont();
    else setBeanSheet({ bean, then: cont });
  };
  const saveBean = async (bean: BeanKey, batch: string, prod: string, exp: string) => {
    try {
      const r = await api.setBean(bean, batch, lastBy || onShift[0] || '', prod, exp);
      setStore({ ...store, beans: r.beans });
      toast.success(`${t[bean === 'espresso' ? 'espresso' : bean]} · ${t.batch} ${batch}`);
      return true;
    } catch (e) {
      handleError(e);
      return false;
    }
  };

  const onPrimary = (view: SlotView) => ensureBatch(beanOf(view.def.slot), () => onPrimaryInner(view));
  const onPrimaryInner = (view: SlotView) => {
    if (view.def.kind === 'espresso') {
      const last = store.last_doses[view.def.slot] ?? store.last_doses.espresso_hot ?? store.last_doses.espresso ?? [630, 870];
      const open = (by: string) => setEspressoSheet({ slot: view.def.slot, d1: last[0], d2: last[1], w1: 0, w2: 0, by });
      if (onShift.length === 0) setStaffSheet({ then: open });
      else open(onShift.length === 1 ? onShift[0] : lastBy && onShift.includes(lastBy) ? lastBy : '');
    } else {
      const l = slotLabel(t, view.def.slot);
      const go = (tank: number) => withStaff(`${l.group} · ${l.item}${multiTank(view) ? ` · ${t.tank} ${tank}` : ''}`, (name) => void startBatch(view, name, undefined, tank));
      // one tank: start in that tank, whatever its number is (a store may keep only tank 5, say)
      if (!multiTank(view)) return go(tankList(store.tanks, view.def.slot)[0] ?? 1);
      // always ask which tank the new drip goes into (never fill one automatically)
      setTankSheet({ view });
    }
  };

  const voidBatch = async (b: Batch) => {
    try {
      await api.void(b.id, dayKey(b.t));
      setBatches((all) => all.map((x) => (x.id === b.id ? { ...x, v: nowMs() } : x)));
      toast(t.resetDone);
    } catch (e) {
      handleError(e);
    }
  };

  const saveStaffList = async (names: string[]) => {
    try {
      const r = await api.staff(names);
      setStore({ ...store, staff: r.staff });
      return r.staff;
    } catch (e) {
      handleError(e);
      return null;
    }
  };

  // ---------------------------------------------------------------- render
  const groups: { key: 'espresso' | 'hot_drip' | 'iced_drip'; every: string }[] = [
    { key: 'espresso', every: espressoLifeH(store.code) === 6 ? t.every6h : t.every3h },
    { key: 'hot_drip', every: t.every30m },
    { key: 'iced_drip', every: t.every1h },
  ];
  const storeName = lang === 'ar' && store.name_ar ? store.name_ar : store.name;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-row">
          <Logo size={34} />
          <div className="topbar-title">
            <div className="topbar-store">
              {storeName}
              {isTraining(store.code) && (
                <span className="training-pill" title={t.trainingNote}>
                  {t.training}
                </span>
              )}
            </div>
            <div className="topbar-sub num">
              {store.code} · {clock(now)}
            </div>
          </div>
          <div className="topbar-clock num" aria-hidden>
            {clock(now)}
          </div>
          <button className="pill" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} aria-label={t.language}>
            {lang === 'ar' ? 'EN' : 'ع'}
          </button>
        </div>
        <StaffBar staff={store.staff} onShift={onShift} onToggle={toggleShift} onAdd={() => setStaffSheet({})} />
      </header>

      <AnimatePresence>
        {alarming.length > 0 && (
          <motion.div
            className="alarm-bar alarm-stack"
            data-n={Math.min(alarming.length, 3)}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            role="alert"
          >
            <div className="alarm-row">
              <IconBell />
              <button type="button" className="alarm-main" aria-expanded={stackOpen} disabled={alarming.length < 2} onClick={() => setStackOpen((o) => !o)}>
                <b className="alarm-name">{alarmName(alarming[0].v, alarming[0].tk)}</b>
                <span className="alarm-sub">
                  {fmt(t.alarmActive, { n: alarming.length })}
                  {alarming.length > 1 && <span className="alarm-more"> · {t.alarmMore}</span>}
                </span>
              </button>
              {soundBlocked ? (
                <button className="btn btn-light alarm-sound" onClick={() => unlockAudio()}>
                  <IconVolume /> {t.tapForSound}
                </button>
              ) : (
                <button className="btn btn-light" onClick={ackAll}>
                  {t.stopAlarm}
                </button>
              )}
            </div>
            {stackOpen && alarming.length > 1 && (
              <ul className="alarm-list">
                {alarming.map(({ v, tk }) => (
                  <li key={tk.current!.id}>
                    <span>{alarmName(v, tk)}</span>
                    <button type="button" className="alarm-silence" onClick={() => ackOne(tk.current!.id)}>
                      {t.silence}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <main className="main">
        <AnimatePresence mode="wait" initial={false} custom={tabDir * (lang === 'ar' ? -1 : 1)} onExitComplete={() => window.scrollTo(0, 0)}>
          <motion.div
            key={tab}
            custom={tabDir * (lang === 'ar' ? -1 : 1)}
            variants={TAB_VARIANTS}
            initial="enter"
            animate="center"
            exit="exit"
          >
            {tab === 'board' && (
              <>
              <BeanStrip
                beans={store.beans ?? {}}
                hidden={BEAN_KEYS.filter((b) => beanUnused(store.na, b, store.espresso_mode))}
                today={dayKey(now)}
                onPick={(bean) => setBeanSheet({ bean, expired: bagExpired(store.beans?.[bean], dayKey(now)) })}
              />
              {GRIND_BEANS.some((b) => !beanUnused(store.na, b, store.espresso_mode)) && (
                <GrindCard
                  checks={checks}
                  now={now}
                  beans={GRIND_BEANS.filter((b) => !beanUnused(store.na, b, store.espresso_mode))}
                  onStart={(bean) => setGrindSheet({ bean })}
                  extra={water && <WaterCell water={water.filter((w) => w.d === shiftOf(now, TZ_OFFSET_MIN).day)} onStart={() => setWaterSheet(true)} />}
                />
              )}
              <div className="board">
                {groups.map((g, gi) => {
                  const vs = views.filter((v) => v.def.group === g.key);
                  return (
                    <motion.section
                      key={g.key}
                      className="station"
                      data-station={g.key}
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.4, delay: gi * 0.06, ease: [0.23, 1, 0.32, 1] }}
                    >
                      <div className="station-head">
                        <h2>{t[g.key]}</h2>
                        <span className="station-every">{g.every}</span>
                      </div>
                      <div className="tiles" data-count={vs.length}>
                        {vs.map((v) => (
                          <Tile
                            key={v.def.slot}
                            view={v}
                            now={now}
                            alarming={alarming.some((a) => a.v === v)}
                            multiTank={multiTank(v)}
                            off={openDown(downs, v.def.slot)}
                            na={isNA(store.na, v.def.slot)}
                            onResetTank={v.def.kind === 'drip' || v.def.kind === 'espresso' ? (tk) => tk.current && (tk.current.id.startsWith('TEST-') ? setTestBatches((all) => all.filter((x) => x.id !== tk.current!.id)) : setEmptySheet({ view: v, tank: tk.tank, batch: tk.current })) : undefined}
                            onNA={() => (isNA(store.na, v.def.slot) ? void setNA(v.def.slot, false) : setNaSheet({ view: v }))}
                            onShot={v.def.kind === 'espresso' ? () => v.current && setShotSheet({ view: v, batch: v.current, d1: 0, d2: 0 }) : undefined}
                            onPower={() => onPower(v)}
                            busy={busySlot === v.def.slot}
                            onPrimary={() => onPrimary(v)}
                            onUndo={() => v.latest && void voidBatch(v.latest)}
                            onMenu={() => {
                              const live = v.tanks.filter((tk) => tk.current && tk.phase !== 'expired' && tk.phase !== 'none').map((tk) => tk.current!).filter((b) => !b.id.startsWith('TEST-'));
                              if (live.length) setResetSheet({ batches: live, pick: live.length === 1 ? live[0].id : undefined });
                            }}
                          />
                        ))}
                      </div>
                    </motion.section>
                  );
                })}
              </div>
              </>
            )}
            {tab === 'log' && <LogView store={store} fetchDay={(d) => api.log(d)} fetchDays={() => api.logDays()} fetchLots={(bns) => api.lots(bns)} liveBatches={batches} liveChecks={checks} liveDowns={downs} onAuthError={onAuthError} />}
            {tab === 'more' && (
              <MoreView
                store={store}
                vapid={vapid}
                awake={awake}
                onSaveStaff={saveStaffList}
                onSignOut={onSignOut}
                geoStatus={geo.status}
                alarmTest={
                  VOICE_TEST_STORES.includes(store.code)
                    ? {
                        slots,
                        tanks: (slot) => tankList(store.tanks, slot),
                        active: testBatches,
                        set: (slot, tank, secs) => {
                          const n = nowMs();
                          const drip = slot.includes('_drip');
                          const b: Batch = { id: `TEST-${slot}-${tank}-${n}`, s: slot, t: n - 1000, r: n - 1000, x: n + secs * 1000, n: 'Test', ...(drip ? { k: tank } : {}) };
                          setTestBatches((all) => [...all.filter((x) => !(x.s === slot && (x.k ?? 1) === tank)), b]);
                          toast.success(`Test timer set: ${secs >= 60 ? '5:30' : '0:05'} left`);
                        },
                        clear: () => setTestBatches([]),
                      }
                    : undefined
                }
                onSaveTanks={async (tanks, pin, force) => {
                  try {
                    const r = await api.setTanks(tanks, pin, force);
                    if (force) {
                      // the removed tanks' running batches ended on the server: mirror that here
                      const now = nowMs();
                      setBatches((all) => all.map((b) => (!b.v && !b.e && b.x > now && b.s.includes('_drip') && !tankList(r.tanks, b.s).includes(b.k ?? 1) ? { ...b, e: now } : b)));
                    }
                    setStore({ ...store, tanks: r.tanks });
                    toast.success(t.tanksSaved);
                    return true;
                  } catch (e) {
                    if (e instanceof ApiError && e.code === 'bad_pin') toast.error(t.badPin);
                    else if (e instanceof ApiError && e.code === 'locked') toast.error(t.pinLocked);
                    else if (e instanceof ApiError && e.code === 'tank_in_use') {
                      // let the store decide: the tank's batch ends if they remove it anyway
                      const list = ((e.data.busy as { slot: string; tank: number }[]) ?? [{ slot: String(e.data.slot), tank: Number(e.data.tank) }])
                        .map((x) => `${itemName(x.slot)} · ${t.tank} ${x.tank}`)
                        .join(', ');
                      return { busy: list };
                    }
                    else handleError(e);
                    return false;
                  }
                }}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      <div className="mn-bar" dir="ltr">
        <MeniscusTabBar
          items={mnOrder.map((k) => ({
            label: k === 'board' ? t.board : k === 'log' ? t.logShort : t.more,
            icon: MN_ICONS[k],
            accent: k === 'board' ? (dock?.state === 'expired' ? '#ef6a5a' : dock?.state === 'soon' ? '#f2a65a' : dock?.state === 'running' ? '#8fc4bd' : '#e78a53') : k === 'log' ? '#fbcb97' : '#a9c9c5',
            badge:
              k === 'board' && dock
                ? dock.n > 0
                  ? { n: dock.n, color: 'var(--red)' }
                  : { color: dock.state === 'soon' ? 'var(--tan-deep)' : 'var(--teal-deep)' }
                : undefined,
          }))}
          value={mnOrder.indexOf(tab)}
          onChange={(i) => goTab(mnOrder[i])}
          theme={dark ? 'dark' : 'light'}
          height={72}
          ariaLabel="Main"
        />
      </div>
      <nav className="tabbar" aria-label="Main">
        {(
          [
            ['board', t.board, <IconBoard key="b" />],
            ['log', t.logShort, <IconLog key="l" />],
            ['more', t.more, <IconMore key="m" />],
          ] as const
        ).map(([k, label, icon]) => {
          const active = tab === k;
          const ring =
            k === 'board' && dock ? (
              <span
                className="tab-ring"
                aria-hidden
                style={{ '--p': dock.p, '--ring-c': dock.state === 'expired' ? 'var(--red)' : dock.state === 'soon' ? 'var(--tan-deep)' : 'var(--teal-deep)' } as React.CSSProperties}
              />
            ) : null;
          return (
            <button key={k} className="tab" data-active={active || undefined} onClick={() => goTab(k)} aria-current={active ? 'page' : undefined}>
              {active ? (
                <motion.span layoutId="tab-bead" className="tab-bead" transition={{ type: 'spring', stiffness: 420, damping: 30 }}>
                  {icon}
                  {ring}
                </motion.span>
              ) : (
                <span className="tab-icon">
                  {icon}
                  {ring}
                </span>
              )}
              <span className="tab-label">{label}</span>
              {active && <motion.span layoutId="tab-dot" className="tab-dot" transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }} />}
              {k === 'board' && dock && dock.n > 0 && <span className="tab-badge">{dock.n}</span>}
            </button>
          );
        })}
      </nav>

      {/* ------------------------------------------------ sheets */}
      <StaffSheet
        open={!!staffSheet}
        onOpenChange={(o) => !o && setStaffSheet(null)}
        staff={store.staff}
        onShift={onShift}
        onPick={(n) => {
          addToShift(n);
          const then = staffSheet?.then;
          setStaffSheet(null);
          then?.(n);
        }}
        onAdd={async (n) => {
          const list = await saveStaffList([...store.staff, n]);
          return !!list;
        }}
      />

      <Sheet open={!!espressoSheet} onOpenChange={(o) => !o && setEspressoSheet(null)} title={espressoSheet ? `${t.espresso} · ${slotLabel(t, espressoSheet.slot).item}` : ''}>
        {espressoSheet && (
          <div className="sheet-body esp-grid">
            <div className="dose-row">
              <DoseStepper label={t.dose1} value={espressoSheet.d1} onChange={(d1) => setEspressoSheet({ ...espressoSheet, d1 })} />
              <DoseStepper label={t.dose2} value={espressoSheet.d2} onChange={(d2) => setEspressoSheet({ ...espressoSheet, d2 })} />
            </div>
            <div className="esp-side">
            <div className="thrown">
              <div className="thrown-title">
                <span>{t.thrownTitle}</span>
                {espressoSheet.w1 + espressoSheet.w2 > 0 && (
                  <motion.span className="thrown-total num" key={espressoSheet.w1 * 100 + espressoSheet.w2} initial={{ opacity: 0.4, y: -2 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
                    = <Grams tenths={thrownTenths(espressoSheet.w1, espressoSheet.w2)} lang={lang} />
                  </motion.span>
                )}
              </div>
              <div className="thrown-row">
                <Counter label={t.dose1} hint={fmt(t.gPerShot, { g: DOSE_TENTHS_G.d1 / 10 })} value={espressoSheet.w1} onChange={(w1) => setEspressoSheet({ ...espressoSheet, w1 })} />
                <Counter label={t.dose2} hint={fmt(t.gPerShot, { g: DOSE_TENTHS_G.d2 / 10 })} value={espressoSheet.w2} onChange={(w2) => setEspressoSheet({ ...espressoSheet, w2 })} />
              </div>
            </div>
            <div className="by">
              <div className="by-label">
                <IconUser /> {t.calibratedBy}
              </div>
              <div className="by-chips" role="radiogroup" aria-label={t.calibratedBy}>
                {shiftOrdered.map((n) => (
                  <button key={n} role="radio" aria-checked={espressoSheet.by === n} className="chip" data-active={espressoSheet.by === n || undefined} onClick={() => setEspressoSheet({ ...espressoSheet, by: n })}>
                    {n}
                  </button>
                ))}
                <button
                  className="chip chip-add"
                  aria-label={t.someoneElse}
                  onClick={() => {
                    const keep = espressoSheet;
                    setEspressoSheet(null);
                    setStaffSheet({ then: (n) => setEspressoSheet({ ...keep, by: n }) });
                  }}
                >
                  <IconPlus />
                </button>
              </div>
            </div>
            <button
              className="btn btn-primary btn-lg"
              disabled={busySlot === espressoSheet.slot || !espressoSheet.by}
              onClick={() => {
                const v = views.find((x) => x.def.slot === espressoSheet.slot)!;
                const d = { d1: espressoSheet.d1, d2: espressoSheet.d2, w1: espressoSheet.w1, w2: espressoSheet.w2 };
                const by = espressoSheet.by;
                setEspressoSheet(null);
                void startBatch(v, by, d);
              }}
            >
              {espressoSheet.by ? t.saveStart : t.pickWho}
            </button>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!whoSheet} onOpenChange={(o) => !o && setWhoSheet(null)} title={t.whoIsDoing}>
        {whoSheet && (
          <div className="sheet-body">
            <p className="sheet-text muted">{whoSheet.label}</p>
            <div className="chip-grid">
              {shiftOrdered.map((n) => (
                <button
                  key={n}
                  className="chip chip-lg"
                  onClick={() => {
                    const then = whoSheet.then;
                    setWhoSheet(null);
                    then(n);
                  }}
                >
                  {n}
                </button>
              ))}
              <button
                className="chip chip-lg chip-other"
                onClick={() => {
                  const then = whoSheet.then;
                  setWhoSheet(null);
                  setStaffSheet({ then });
                }}
              >
                {t.someoneElse}
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <BeanSheet
        state={beanSheet}
        current={beanSheet ? store.beans?.[beanSheet.bean] : undefined}
        canScan={canScanBag(store.code)}
        onClose={() => setBeanSheet(null)}
        onSkip={() => {
          if (!beanSheet) return;
          const { bean, then } = beanSheet;
          setSkippedBeans(new Set([...skippedBeans, bean]));
          setBeanSheet(null);
          then?.();
        }}
        onSave={async (batch, prod, exp) => {
          if (!beanSheet) return;
          const { bean, then } = beanSheet;
          if (await saveBean(bean, batch, prod, exp)) {
            setBeanSheet(null);
            then?.();
          }
        }}
      />

      <DiscardSheet
        state={discardSheet}
        onClose={() => setDiscardSheet(null)}
        onSave={async (ml) => {
          if (!discardSheet) return;
          const { id, day } = discardSheet;
          setDiscardSheet(null);
          if (ml <= 0) return;
          try {
            await api.discard(id, day, ml);
            setBatches((all) => all.map((x) => (x.id === id ? { ...x, dl: ml } : x)));
            toast.success(t.discardSaved);
          } catch (e) {
            handleError(e);
          }
        }}
      />

      <WaterSheet
        open={waterSheet}
        people={onShift}
        defaultPerson={onShift.length === 1 ? onShift[0] : lastBy && onShift.includes(lastBy) ? lastBy : ''}
        onClose={() => setWaterSheet(false)}
        onSave={saveWater}
      />

      <GrindSheet
        open={!!grindSheet}
        bean={grindSheet?.bean ?? 'ethiopian'}
        now={now}
        people={onShift}
        defaultPerson={onShift.length === 1 ? onShift[0] : lastBy && onShift.includes(lastBy) ? lastBy : ''}
        onClose={() => setGrindSheet(null)}
        onSave={saveCheck}
      />

      <Sheet open={!!emptySheet} onOpenChange={(o) => !o && setEmptySheet(null)} title={emptySheet ? fmt(t.resetTankTitle, { tank: tankName(emptySheet.view, emptySheet.tank) }) : ''}>
        {emptySheet && (
          <div className="sheet-body">
            <p className="sheet-text">{emptySheet.view.def.kind === 'espresso' ? t.resetEspressoText : t.resetTankText}</p>
            <div className="sheet-actions">
              <button className="btn btn-ghost btn-lg" onClick={() => setEmptySheet(null)}>
                {t.cancel}
              </button>
              <button className="btn btn-danger btn-lg" onClick={() => void emptyTank()}>
                ↺ {emptySheet.view.def.kind === 'espresso' ? t.resetEspresso : t.resetTank}
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!naSheet} onOpenChange={(o) => !o && setNaSheet(null)} title={naSheet ? fmt(t.naTitle, { item: itemName(naSheet.view.def.slot) }) : ''}>
        {naSheet && (
          <div className="sheet-body">
            <p className="sheet-text">{t.naText}</p>
            <div className="sheet-actions">
              <button className="btn btn-ghost btn-lg" onClick={() => setNaSheet(null)}>
                {t.cancel}
              </button>
              <button className="btn btn-primary btn-lg" onClick={() => void setNA(naSheet.view.def.slot, true)}>
                {t.naConfirm}
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!shotSheet} onOpenChange={(o) => !o && setShotSheet(null)} title={shotSheet ? `${t.shotsTitle} · ${slotLabel(t, shotSheet.view.def.slot).item}` : ''}>
        {shotSheet && (
          <div className="sheet-body">
            <p className="sheet-text muted">{t.shotsHint}</p>
            <div className="shot-counters">
              <Counter label={t.dose1} hint={fmt(t.gPerShot, { g: DOSE_TENTHS_G.d1 / 10 })} value={shotSheet.d1} onChange={(v) => setShotSheet({ ...shotSheet, d1: v })} />
              <Counter label={t.dose2} hint={fmt(t.gPerShot, { g: DOSE_TENTHS_G.d2 / 10 })} value={shotSheet.d2} onChange={(v) => setShotSheet({ ...shotSheet, d2: v })} />
            </div>
            <div className="sheet-actions">
              <button className="btn btn-ghost btn-lg" onClick={() => setShotSheet(null)}>
                {t.cancel}
              </button>
              <button className="btn btn-primary btn-lg" disabled={shotSheet.d1 + shotSheet.d2 === 0} onClick={() => void saveShots()}>
                {t.save} · {shotSheet.d1 + shotSheet.d2} · <Grams tenths={thrownTenths(shotSheet.d1, shotSheet.d2)} lang={lang} />
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!powerSheet} onOpenChange={(o) => !o && setPowerSheet(null)} title={powerSheet ? fmt(t.offTitle, { item: itemName(powerSheet.view.def.slot) }) : ''}>
        {powerSheet && (
          <div className="sheet-body">
            <p className="sheet-text">{t.offText}</p>
            <div className="sheet-actions">
              <button className="btn btn-ghost btn-lg" onClick={() => setPowerSheet(null)}>
                {t.cancel}
              </button>
              <button className="btn btn-primary btn-lg" onClick={() => turnOff(powerSheet.view)}>
                {t.powerOff}
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!tankSheet} onOpenChange={(o) => !o && setTankSheet(null)} title={t.whichTank}>
        {tankSheet && (
          <div className="sheet-body">
            <p className="sheet-text muted">
              {slotLabel(t, tankSheet.view.def.slot).group} · {slotLabel(t, tankSheet.view.def.slot).item} —{' '}
              {tankSheet.view.tanks.every((tk) => tk.phase !== 'none') ? t.allTanksInUse : t.pickTank}
            </p>
            <div className="tank-grid">
              {tankSheet.view.tanks.map((tk) => (
                <button
                  key={tk.tank}
                  className="tank-pick"
                  data-phase={tk.phase}
                  onClick={() => {
                    const v = tankSheet.view;
                    setTankSheet(null);
                    const l = slotLabel(t, v.def.slot);
                    withStaff(`${l.group} · ${l.item} · ${t.tank} ${tk.tank}`, (name) => void startBatch(v, name, undefined, tk.tank));
                  }}
                >
                  <span className="tank-pick-name">
                    {t.tank} {tk.tank}
                  </span>
                  <span className="tank-pick-state num">{tankStatus(tk, t)}</span>
                </button>
              ))}
            </div>
            {tankSheet.view.tanks.some((tk) => tk.phase !== 'none') && <p className="sheet-text muted small">{t.tankReplaceHint}</p>}
          </div>
        )}
      </Sheet>

      <Sheet open={!!resetSheet} onOpenChange={(o) => !o && setResetSheet(null)} title={t.reset}>
        {resetSheet && (
          <div className="sheet-body">
            <p className="sheet-text">{t.resetConfirm}</p>
            <div className="reset-list" role="radiogroup">
              {resetSheet.batches.map((b) => (
                <button
                  key={b.id}
                  role="radio"
                  aria-checked={resetSheet.pick === b.id}
                  className="reset-item"
                  data-active={resetSheet.pick === b.id || undefined}
                  onClick={() => setResetSheet({ ...resetSheet, pick: b.id })}
                >
                  <b>
                    {slotLabel(t, b.s).group} · {slotLabel(t, b.s).item}
                    {b.s.includes('_drip') && tanksFor(store.tanks, b.s) > 1 ? ` · ${t.tank} ${tankOf(b)}` : ''}
                  </b>
                  <span className="num muted">
                    {clock(b.t)} · {b.n}
                  </span>
                </button>
              ))}
            </div>
            <div className="btn-row">
              <button className="btn btn-ghost btn-lg" onClick={() => setResetSheet(null)}>
                {t.cancel}
              </button>
              <button
                className="btn btn-danger btn-lg"
                disabled={!resetSheet.pick}
                onClick={() => {
                  const b = resetSheet.batches.find((x) => x.id === resetSheet.pick);
                  setResetSheet(null);
                  if (b) void voidBatch(b);
                }}
              >
                {t.confirm}
              </button>
            </div>
          </div>
        )}
      </Sheet>

    </div>
  );
}

// ---------------------------------------------------------------- tanks

/** "12:04 left", "Brewing 3:10", "Check now +2:00", "Empty". */
export function tankStatus(tk: TankView, t: ReturnType<typeof useI18n>['t']) {
  if (tk.phase === 'none') return t.tankEmpty;
  if (tk.phase === 'brewing') return `${t.brewing} ${countdown(tk.remaining)}`;
  if (tk.phase === 'expired') return `${t.expired} +${countdown(-tk.remaining)}`;
  return `${countdown(tk.remaining)} ${t.fresh}`;
}

// ---------------------------------------------------------------- bean batches

function BeanIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <ellipse cx="12" cy="12" rx="6.6" ry="9.2" transform="rotate(32 12 12)" fill="currentColor" />
      <path d="M8.9 18.4c2.6-2.2 1.2-5.6 3.3-7.6 1.7-1.6 2.6-3.1 2.9-4.9" fill="none" stroke="rgba(255,255,255,.85)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Bag-label cards: bean, current batch code, and when / by whom the bag was opened. */
function BeanStrip({ beans, hidden, today, onPick }: { beans: StoreInfo['beans']; hidden: BeanKey[]; today: string; onPick: (b: BeanKey) => void }) {
  const { t, lang } = useI18n();
  const shown = BEAN_KEYS.filter((b) => !hidden.includes(b));
  if (!shown.length) return null;
  return (
    <div className="bag-row" role="group" aria-label={t.batches} data-count={shown.length}>
      {shown.map((b) => {
        const info = beans?.[b];
        const cur = info?.cur;
        const expired = bagExpired(info, today);
        const soon = !expired && !!info?.exp && info.exp <= addDays(today, 7);
        return (
          <button
            key={b}
            className="bag"
            data-bean={b}
            data-missing={!cur || (!!cur && !info?.exp) || undefined}
            data-expired={expired || undefined}
            data-soon={soon || undefined}
            onClick={() => onPick(b)}
          >
            <span className="bag-top">
              <span className="bag-icon">
                <BeanIcon />
              </span>
              <span className="bag-name">{t[b === 'espresso' ? 'espresso' : b]}</span>
              <IconChevron dir="right" />
            </span>
            <span className="bag-perf" aria-hidden />
            <span className="bag-code num" dir="ltr">
              {cur ?? `${t.addBatch} +`}
            </span>
            <span className="bag-meta num">
              {!cur
                ? t.tapToAdd
                : info?.exp
                  ? `${expired ? t.bagExpiredTitle : t.expShort} ${formatDay(info.exp, lang)}`
                  : t.bagDatesMissing}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** "12 Nov 2026" in the store's language. */
function bagDay(day: string, lang: 'en' | 'ar') {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
}

/** Same day n months later (clamped by the date itself). */
function plusMonths(day: string, n: number) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

function BeanSheet({
  state,
  current,
  canScan,
  onClose,
  onSave,
  onSkip,
}: {
  state: null | { bean: BeanKey; then?: () => void; expired?: boolean };
  current?: BeanBatch;
  /** show Scan bag label (stores testing it) */
  canScan: boolean;
  onClose: () => void;
  onSave: (batch: string, prod: string, exp: string) => Promise<void>;
  onSkip: () => void;
}) {
  const { t, lang } = useI18n();
  const [value, setValue] = useState('');
  const [prod, setProd] = useState('');
  const [exp, setExp] = useState('');
  const [saving, setSaving] = useState(false);
  const [dateOpen, setDateOpen] = useState<null | 'prod' | 'exp'>(null);
  const [scan, setScan] = useState<null | 'reading' | 'done' | 'partial'>(null);
  const [otherBean, setOtherBean] = useState<BeanKey | null>(null);
  const [otherBeanBatch, setOtherBeanBatch] = useState('');
  const photoRef = useRef<HTMLInputElement>(null);
  // live camera with a guide box, read on the tablet first; without camera access, a photo from the system camera
  const [cam, setCam] = useState(false);
  const [noLiveCam, setNoLiveCam] = useState(false);
  useEffect(() => {
    if (state && canScan) warmLabelReader();
  }, [state, canScan]);
  useEffect(() => {
    if (!state) return;
    setScan(null);
    setCam(false);
    setOtherBean(null);
    // a bag without dates yet: keep its batch number and just ask for the dates
    const keep = current?.cur && !current.exp && !state.expired;
    setValue(keep ? current!.cur : '');
    setProd('');
    setExp('');
    setDateOpen(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  if (!state) return <Sheet open={false} onOpenChange={() => {}} title="">{null}</Sheet>;
  const name = t[state.bean === 'espresso' ? 'espresso' : state.bean];
  const valid = normalizeBatch(value);
  const today = dayKey(nowMs());
  const dateError = !prod || !exp ? '' : prod > today ? t.prodFuture : exp < prod ? t.expBeforeProd : exp < today ? t.alreadyExpired : '';
  const ok = !!valid && !!prod && !!exp && !dateError && scan !== 'reading';
  // the production day is printed inside most batch codes: flag a date that doesn't match (doesn't block saving)
  const codeDay = valid ? batchCodeDay(valid) : null;
  const prodWarn = codeDay && prod && prod !== codeDay ? fmt(t.prodCodeMismatch, { date: bagDay(codeDay, lang) }) : '';
  const onPhoto = (file: File | undefined) => file && applyScan(async () => api.scanBag(await shrinkPhoto(file), state.bean));
  const onBox = (box: HTMLCanvasElement) => {
    setCam(false);
    void applyScan(() => readLabelBox(box, state.bean));
  };
  const startScan = () => {
    setDateOpen(null);
    if (!noLiveCam && typeof navigator.mediaDevices?.getUserMedia === 'function') setCam(true);
    else photoRef.current?.click();
  };
  const applyScan = async (read: () => Promise<{ batch: string; prod: string; exp: string; looksLike?: BeanKey }>) => {
    setScan('reading');
    setDateOpen(null);
    try {
      const r = await read();
      if (r.batch) setValue(r.batch);
      if (r.prod) setProd(r.prod);
      if (r.exp) setExp(r.exp);
      setScan(r.batch && r.prod && r.exp ? 'done' : 'partial');
      setOtherBean(r.looksLike ?? null);
      setOtherBeanBatch(r.batch);
      haptic(15);
    } catch (e) {
      setScan(null);
      toast.error(e instanceof ApiError && e.code === 'offline' ? t.scanOffline : e instanceof ApiError && e.code === 'scan_limit' ? t.scanLimit : t.scanFailed);
    }
  };
  const submit = async () => {
    if (!ok) return;
    setSaving(true);
    await onSave(valid!, prod, exp);
    setSaving(false);
  };
  return (
    <Sheet open onOpenChange={(o) => !o && !state.expired && onClose()} title={`${name} · ${t.batchNumber}`} dismissible={!state.expired}>
      <form
        className="sheet-body"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {state.expired && current?.exp && (
          <div className="bag-expired-note">
            <b>{t.bagExpiredTitle}</b>
            <span>{fmt(t.bagExpiredText, { batch: current.cur, date: formatDay(current.exp, lang) })}</span>
          </div>
        )}
        {!state.expired && state.then && !current?.cur && <p className="sheet-text muted">{t.batchFirstTime}</p>}
        {!state.expired && current?.cur && (
          <div className="batch-current">
            <span className="muted small">{t.batchInUse}</span>
            <span className="batch-current-value num" dir="ltr">
              #{current.cur}
            </span>
            <span className="muted small">
              {current.exp ? `${t.expShort} ${formatDay(current.exp, lang)}` : t.bagDatesMissing}
              {current.by ? ` · ${current.by}` : ''}
            </span>
          </div>
        )}
        <input
          ref={photoRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            void onPhoto(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        {canScan && cam && (
          <ScanCamera
            onCapture={onBox}
            onCancel={() => setCam(false)}
            onFail={() => {
              // no camera access in the page (permission or browser): a photo from the system camera still works
              setCam(false);
              setNoLiveCam(true);
              toast(t.scanUsePhoto);
            }}
          />
        )}
        {canScan && !cam && (
          <button type="button" className="btn btn-scan btn-lg" disabled={scan === 'reading'} onClick={startScan}>
            {scan === 'reading' ? <span className="spinner" aria-hidden /> : <IconCamera />}
            {scan === 'reading' ? t.scanning : t.scanBag}
          </button>
        )}
        {(scan === 'done' || scan === 'partial') && <p className="scan-note" data-partial={scan === 'partial' || undefined}>{scan === 'done' ? t.scanDone : t.scanPartial}</p>}
        {otherBean && value === otherBeanBatch && (
          <p className="scan-note" data-partial>
            {fmt(t.scanOtherBean, { bean: t[otherBean === 'espresso' ? 'espresso' : otherBean] })}
          </p>
        )}
        <label className="field">
          <span>{current?.cur && !(current && !current.exp && value === current.cur) ? t.newBagBatch : t.batchNumber}</span>
          <input
            className="input input-lg num"
            dir="ltr"
            value={value}
            onChange={(e) => setValue(e.target.value.toUpperCase())}
            placeholder="A1234"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            maxLength={30}
          />
        </label>
        {!!current?.recent?.length && (
          <div className="batch-recent">
            <span className="muted small">{t.recentBatches}</span>
            <div className="by-chips">
              {current.recent.map((r) => (
                <button type="button" key={r} className="chip num" dir="ltr" onClick={() => setValue(r)}>
                  #{r}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="bag-dates">
          {(['prod', 'exp'] as const).map((f) => {
            const v = f === 'prod' ? prod : exp;
            return (
              <div className="field" key={f}>
                <span id={`bag-${f}-label`}>{f === 'prod' ? t.prodDate : t.expDate}</span>
                <button
                  type="button"
                  className="input date-btn num"
                  data-empty={!v || undefined}
                  data-active={dateOpen === f || undefined}
                  aria-labelledby={`bag-${f}-label`}
                  aria-expanded={dateOpen === f}
                  onClick={() => setDateOpen(dateOpen === f ? null : f)}
                >
                  <span>{v ? bagDay(v, lang) : t.selectDate}</span>
                  <IconChevron dir={dateOpen === f ? 'up' : 'down'} />
                </button>
              </div>
            );
          })}
          {dateOpen && (
            <DatePanel
              key={dateOpen}
              value={dateOpen === 'prod' ? prod : exp}
              focus={dateOpen === 'prod' ? today : prod || today}
              presets={
                dateOpen === 'prod'
                  ? [
                      { label: t.today, day: today },
                      { label: t.yesterday, day: addDays(today, -1) },
                    ]
                  : [
                      { label: t.inSixMonths, day: plusMonths(prod || today, 6) },
                      { label: t.inOneYear, day: plusMonths(prod || today, 12) },
                    ]
              }
              min={dateOpen === 'prod' ? addDays(today, -365 * 3) : prod || today}
              max={dateOpen === 'prod' ? today : addDays(today, 365 * 5)}
              onSelect={(d) => {
                if (dateOpen === 'prod') {
                  setProd(d);
                  // the expiry can't be before the production date: clear it if it now is, and move on to it
                  const clearExp = !!exp && exp < d;
                  if (clearExp) setExp('');
                  setDateOpen(!exp || clearExp ? 'exp' : null);
                } else {
                  setExp(d);
                  setDateOpen(null);
                }
              }}
            />
          )}
        </div>
        {dateError && <p className="bag-date-error">{dateError}</p>}
        {!dateError && prodWarn && <p className="bag-date-error" data-warn>{prodWarn}</p>}
        <button className="btn btn-primary btn-lg" disabled={!ok || saving}>
          {t.saveBatch}
        </button>
        {state.then && !state.expired && (
          <button type="button" className="btn btn-ghost" onClick={onSkip}>
            {t.skipForNow}
          </button>
        )}
        {state.expired && (
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t.cancel}
          </button>
        )}
      </form>
    </Sheet>
  );
}

/** Camera photo -> JPEG data URL at most 1280 px on its longest side (keeps the upload small and the label readable). */
async function shrinkPhoto(file: File): Promise<string> {
  const MAX = 1280;
  let src: CanvasImageSource & { width: number; height: number };
  try {
    src = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      src = img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  }
  const k = Math.min(1, MAX / Math.max(src.width, src.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(src.width * k);
  canvas.height = Math.round(src.height * k);
  canvas.getContext('2d')!.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// ---------------------------------------------------------------- thrown shots counter

function Counter({ label, hint, value, onChange }: { label: string; hint: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="counter" data-active={value > 0 || undefined}>
      <span className="counter-label">
        {label} <small className="counter-hint num">{hint}</small>
      </span>
      <button type="button" className="counter-btn" onClick={() => onChange(Math.max(0, value - 1))} disabled={value === 0} aria-label={`${label} −`}>
        <IconMinus />
      </button>
      <span className="counter-value num">{value}</span>
      <button type="button" className="counter-btn" onClick={() => onChange(Math.min(MAX_THROWN, value + 1))} aria-label={`${label} +`}>
        <IconPlus />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- staff

function StaffBar({ staff, onShift, onToggle, onAdd }: { staff: string[]; onShift: string[]; onToggle: (n: string) => void; onAdd: () => void }) {
  const { t } = useI18n();
  // people on shift first, then everyone else
  const ordered = [...onShift, ...staff.filter((n) => !onShift.includes(n))];
  return (
    <div className="staffbar" role="group" aria-label={t.onShift}>
      <span className="staffbar-label">
        {t.onShift}
        {onShift.length > 0 && <span className="staffbar-count num">{onShift.length}</span>}
      </span>
      <div className="staffbar-chips">
        {ordered.map((n) => (
          <button key={n} aria-pressed={onShift.includes(n)} className="chip" data-active={onShift.includes(n) || undefined} onClick={() => onToggle(n)}>
            {onShift.includes(n) && <span className="chip-check" aria-hidden>✓</span>}
            {n}
          </button>
        ))}
        <button className="chip chip-add" onClick={onAdd} aria-label={t.addName}>
          <IconPlus />
        </button>
      </div>
    </div>
  );
}

function StaffSheet({
  open,
  onOpenChange,
  staff,
  onShift,
  onPick,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  staff: string[];
  onShift: string[];
  onPick: (n: string) => void;
  onAdd: (n: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) setName('');
  }, [open]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t.whoIsCalibrating}>
      <div className="sheet-body">
        {staff.length > 0 && (
          <div className="chip-grid">
            {staff.map((n) => (
              <button key={n} className="chip chip-lg" data-active={onShift.includes(n) || undefined} onClick={() => onPick(n)}>
                {n}
              </button>
            ))}
          </div>
        )}
        <form
          className="add-row"
          onSubmit={async (e) => {
            e.preventDefault();
            const n = name.trim();
            if (!n) return;
            setSaving(true);
            const ok = await onAdd(n);
            setSaving(false);
            if (ok) onPick(n);
          }}
        >
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.namePlaceholder} maxLength={40} autoComplete="off" enterKeyHint="done" />
          <button className="btn btn-primary" disabled={!name.trim() || saving}>
            {t.add}
          </button>
        </form>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- discard

function DiscardSheet({ state, onClose, onSave }: { state: null | { id: string; label: string; iced: boolean }; onClose: () => void; onSave: (ml: number) => void }) {
  const { t, lang } = useI18n();
  const [custom, setCustom] = useState<number | null>(null);
  const [left, setLeft] = useState(10);
  useEffect(() => {
    if (!state) return;
    setCustom(null);
    setLeft(10);
  }, [state]);
  // Closes by itself (= nothing discarded) so a busy barista can just walk away.
  useEffect(() => {
    if (!state || custom !== null) return;
    if (left <= 0) {
      onSave(0);
      return;
    }
    const id = setTimeout(() => setLeft((l) => l - 1), 1000);
    return () => clearTimeout(id);
  }, [state, left, custom, onSave]);

  const litres = (ml: number) => {
    const map: Record<number, string> = { 250: '¼', 500: '½', 750: '¾' };
    return map[ml] ?? String(ml / 1000);
  };

  return (
    <Sheet open={!!state} onOpenChange={(o) => !o && onClose()} title={t.discardTitle}>
      {state && (
        <div className="sheet-body">
          <p className="sheet-text muted">{state.label}</p>
          {custom === null ? (
            <>
              <div className="chip-grid chip-grid-4">
                <button className="chip chip-lg" onClick={() => onSave(0)}>
                  {t.discardNone}
                </button>
                {DISCARD_QUICK_ML.map((ml) => (
                  <button key={ml} className="chip chip-lg chip-stack" onClick={() => onSave(ml)}>
                    <span>
                      <span className="num">{litres(ml)}</span>&nbsp;{t.litres}
                    </span>
                    <small>
                      <Grams tenths={dripTenths(ml, state?.iced)} lang={lang} />
                    </small>
                  </button>
                ))}
                <button className="chip chip-lg" onClick={() => setCustom(1000)}>
                  {t.other}
                </button>
              </div>
              <div className="autoclose" aria-hidden>
                <motion.div className="autoclose-bar" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: 10, ease: 'linear' }} />
              </div>
            </>
          ) : (
            <div className="litre-stepper">
              <button className="round-btn" onClick={() => setCustom(Math.max(250, custom - 250))} aria-label="−">
                <IconMinus />
              </button>
              <div className="litre-value num">
                {(custom / 1000).toFixed(2).replace(/\.?0+$/, '')} <small>{t.litres}</small>
                <div className="litre-grams">
                  = <Grams tenths={dripTenths(custom, state?.iced)} lang={lang} />
                </div>
              </div>
              <button className="round-btn" onClick={() => setCustom(Math.min(50000, custom + 250))} aria-label="+">
                <IconPlus />
              </button>
              <button className="btn btn-primary btn-lg litre-save" onClick={() => onSave(custom)}>
                {t.save}
              </button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
