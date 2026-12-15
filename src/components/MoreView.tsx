import { useEffect, useState } from 'react';
import { nowMs } from '../lib/time';
import { toast } from 'sonner';
import { type Batch, type SlotDef, type StoreInfo, type Tanks, tankList, packTanks, MAX_TANKS, isNA } from '../../shared/config';
import { api } from '../lib/api';
import { useI18n, fmt, slotLabel } from '../lib/i18n';
import { Sheet } from './Sheet';
import { testSound } from '../lib/sound';
import { IconBell, IconGlobe, IconX, IconPlus, IconChat } from './Icons';

/** Support WhatsApp number (international format, digits only) for the "Need help?" button. */
const HELP_WHATSAPP = '966511270535';

/** Where web push can work: Chrome/Edge/Samsung/Firefox, and iPhone/iPad only when opened from the Home Screen (iOS 16.4+). */
function pushEnvironment() {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return { supported, iosNeedsInstall: ios && !standalone };
}

/** The service worker registration, registering it if needed; fails after 10 s instead of hanging. */
async function swRegistration(): Promise<ServiceWorkerRegistration> {
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'));
  if (reg.active) return reg;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('service worker not ready')), 10000)),
  ]);
}

function b64ToBytes(b64: string) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function MoreView({
  store,
  vapid,
  awake,
  geoStatus,
  onSaveTanks,
  onSaveStaff,
  onSignOut,
  alarmTest,
}: {
  alarmTest?: AlarmTest;
  store: StoreInfo;
  vapid: string;
  awake: boolean;
  geoStatus: string;
  onSaveTanks: (tanks: Record<string, Tanks>, pin: string, force?: boolean) => Promise<boolean | { busy: string }>;
  onSaveStaff: (names: string[]) => Promise<string[] | null>;
  onSignOut: () => void;
}) {
  const { t, lang, setLang } = useI18n();
  const [pushState, setPushState] = useState<'unsupported' | 'ios-install' | 'blocked' | 'off' | 'on' | 'busy'>('off');
  const [name, setName] = useState('');

  const env = pushEnvironment();
  const pushSupported = env.supported && !!vapid;

  useEffect(() => {
    if (env.iosNeedsInstall) return setPushState('ios-install');
    if (!pushSupported) return setPushState('unsupported');
    if (Notification.permission === 'denied') return setPushState('blocked');
    let alive = true;
    swRegistration()
      .then(async (reg) => alive && setPushState((await reg.pushManager.getSubscription()) ? 'on' : 'off'))
      .catch(() => alive && setPushState('off'));
    return () => {
      alive = false;
    };
  }, [pushSupported, env.iosNeedsInstall]);

  const turnOn = async () => {
    setPushState('busy');
    try {
      // Ask first, directly inside the tap: iPhone ignores a permission request that comes after other awaits.
      const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (perm !== 'granted') {
        setPushState(perm === 'denied' ? 'blocked' : 'off');
        if (perm === 'denied') toast.error(t.notifBlocked);
        return;
      }
      const reg = await swRegistration();
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(vapid) }));
      await api.subscribe(sub.toJSON());
      setPushState('on');
      toast.success(t.notifOnToast);
    } catch (e) {
      console.error(e);
      toast.error(`${t.notifFailed} (${e instanceof Error ? e.name || e.message : 'error'})`);
      setPushState('off');
    }
  };

  const turnOff = async () => {
    setPushState('busy');
    try {
      const reg = await swRegistration();
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await api.unsubscribe(existing.endpoint).catch(() => {});
        await existing.unsubscribe();
      }
    } catch (e) {
      console.error(e);
    }
    setPushState('off');
  };

  const sendTest = async () => {
    try {
      await api.testPush();
      toast(t.notifTestSent);
    } catch {
      toast.error(t.notifFailed);
    }
  };

  return (
    <div className="more">
      <section className="card">
        <h2 className="card-title">
          <IconBell /> {t.alarmHelpTitle}
        </h2>
        <p className="card-text">{t.alarmHelp}</p>
        <div className="setting">
          <span>{t.sound}</span>
          <button className="btn btn-ghost" onClick={testSound}>
            {t.testSound}
          </button>
        </div>
        <div className="setting setting-notif">
          <span>{t.notifications}</span>
          {pushState === 'ios-install' || pushState === 'unsupported' || pushState === 'blocked' ? null : (
            <button
              className="switch"
              role="switch"
              aria-checked={pushState === 'on'}
              aria-busy={pushState === 'busy' || undefined}
              onClick={() => (pushState === 'on' ? turnOff() : turnOn())}
              disabled={pushState === 'busy'}
            >
              <span className="switch-thumb" />
            </button>
          )}
        </div>
        {pushState === 'ios-install' && (
          <ol className="howto">
            <li>{t.iosStep1}</li>
            <li>{t.iosStep2}</li>
            <li>{t.iosStep3}</li>
          </ol>
        )}
        {pushState === 'unsupported' && <p className="howto-note">{t.notifUnsupported}</p>}
        {pushState === 'blocked' && <p className="howto-note">{t.notifBlockedHelp}</p>}
        {pushState === 'on' && (
          <div className="setting">
            <span className="muted small">{t.notifOn}</span>
            <button className="btn btn-ghost" onClick={sendTest}>
              {t.notifTest}
            </button>
          </div>
        )}
        <div className="setting">
          <span>{t.screenAwake}</span>
          <span className="status-chip" data-on={awake || undefined}>{awake ? '●' : '○'}</span>
        </div>
      </section>

      {alarmTest && <AlarmTestCard test={alarmTest} />}

      <TanksCard store={store} onSave={onSaveTanks} />

      <section className="card">
        <h2 className="card-title">{t.staff}</h2>
        <ul className="staff-list">
          {store.staff.map((n) => (
            <li key={n}>
              <span>{n}</span>
              <button className="icon-btn" aria-label={`${t.removeName} ${n}`} onClick={() => onSaveStaff(store.staff.filter((x) => x !== n))}>
                <IconX />
              </button>
            </li>
          ))}
        </ul>
        <form
          className="add-row"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return;
            if (await onSaveStaff([...store.staff, name.trim()])) setName('');
          }}
        >
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.namePlaceholder} maxLength={40} />
          <button className="btn btn-primary" disabled={!name.trim()} aria-label={t.add}>
            <IconPlus />
          </button>
        </form>
      </section>

      <section className="card">
        <div className="setting">
          <span>
            <IconGlobe /> {t.language}
          </span>
          <div className="segmented">
            <button data-active={lang === 'en' || undefined} onClick={() => setLang('en')}>English</button>
            <button data-active={lang === 'ar' || undefined} onClick={() => setLang('ar')}>العربية</button>
          </div>
        </div>
        <div className="setting">
          <span>{t.install}</span>
          <span className="muted small">{t.installHint}</span>
        </div>
      </section>

      <a
        className="card help-card"
        href={`https://wa.me/${HELP_WHATSAPP}?text=${encodeURIComponent(fmt(t.needHelpMsg, { store: `${store.name} (${store.code})` }))}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="help-icon" aria-hidden>
          <IconChat />
        </span>
        <span className="help-text">
          <b>{t.needHelp}</b>
          <small>{t.needHelpHint}</small>
        </span>
      </a>

      <button className="btn btn-ghost btn-lg signout" onClick={onSignOut}>
        {t.signOut}
      </button>
      <p className="footnote">
        {store.name} · {store.code}
      </p>
    </div>
  );
}

const DRIP_SLOTS = ['hot_drip:ethiopian', 'hot_drip:brazilian', 'iced_drip:ethiopian', 'iced_drip:brazilian'];

/** Drip tanks per item; saving asks for the store PIN. */
function TanksCard({ store, onSave }: { store: StoreInfo; onSave: (tanks: Record<string, Tanks>, pin: string, force?: boolean) => Promise<boolean | { busy: string }> }) {
  const { t } = useI18n();
  const current = () => Object.fromEntries(DRIP_SLOTS.map((k) => [k, tankList(store.tanks, k)]));
  const [tanks, setTanks] = useState<Record<string, number[]>>(current);
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [inUse, setInUse] = useState(''); // tanks that still have coffee: ask before removing
  useEffect(() => setTanks(current()), [store.tanks]); // eslint-disable-line react-hooks/exhaustive-deps
  const slots = DRIP_SLOTS.filter((k) => !isNA(store.na, k));
  if (!slots.length) return null;
  const changes = slots
    .map((k) => {
      const was = tankList(store.tanks, k);
      const now = tanks[k];
      return { k, off: was.filter((x) => !now.includes(x)), on: now.filter((x) => !was.includes(x)) };
    })
    .filter((c) => c.off.length || c.on.length);
  const changed = changes.length > 0;
  const toggle = (k: string, n: number) => {
    const cur = tanks[k];
    if (cur.includes(n)) {
      if (cur.length <= 1) return toast.error(t.tankKeepOne);
      setTanks({ ...tanks, [k]: cur.filter((x) => x !== n) });
    } else setTanks({ ...tanks, [k]: [...cur, n].sort((a, b) => a - b) });
  };
  const close = () => {
    setPinOpen(false);
    setPin('');
    setInUse('');
  };
  const save = async (force = false) => {
    setBusy(true);
    const r = await onSave({ ...store.tanks, ...Object.fromEntries(slots.map((k) => [k, packTanks(tanks[k])])) }, pin, force);
    setBusy(false);
    if (r && typeof r === 'object') return setInUse(r.busy); // keep the PIN for "remove anyway"
    if (r) close();
    else setPin('');
  };
  return (
    <section className="card">
      <h2 className="card-title">{t.tanksTitle}</h2>
      <p className="card-text">{t.tanksHint}</p>
      <div className="tank-settings">
        {slots.map((k) => {
          const l = slotLabel(t, k);
          const on = tanks[k];
          return (
            <div className="tank-setting tank-setting-pick" key={k}>
              <span>
                {l.group} · {l.item}
              </span>
              <div className="tank-toggles" role="group" aria-label={`${l.group} ${l.item}`}>
                {Array.from({ length: MAX_TANKS }, (_, i) => i + 1).map((n) => (
                  <button
                    type="button"
                    key={n}
                    className="tank-toggle num"
                    aria-pressed={on.includes(n)}
                    aria-label={`${t.tank} ${n}`}
                    onClick={() => toggle(k, n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {changed && (
        <div className="setting">
          <button className="btn btn-ghost" onClick={() => setTanks(current())}>
            {t.cancel}
          </button>
          <button className="btn btn-primary" onClick={() => setPinOpen(true)}>
            {t.tanksSave}
          </button>
        </div>
      )}
      <Sheet open={pinOpen} onOpenChange={(o) => !o && close()} title={inUse ? t.tanksBusyTitle : t.pinTitle}>
        {inUse ? (
          <div className="sheet-body">
            <p className="sheet-text">{fmt(t.tanksBusyText, { list: inUse })}</p>
            <div className="sheet-actions">
              <button className="btn btn-ghost btn-lg" onClick={close}>
                {t.cancel}
              </button>
              <button className="btn btn-danger btn-lg" disabled={busy} onClick={() => void save(true)}>
                {t.removeAnyway}
              </button>
            </div>
          </div>
        ) : (
        <form
          className="sheet-body"
          onSubmit={(e) => {
            e.preventDefault();
            if (pin.length >= 4) void save();
          }}
        >
          <ul className="tank-changes">
            {changes.map((c) => {
              const l = slotLabel(t, c.k);
              return (
                <li key={c.k}>
                  <b>
                    {l.group} · {l.item}
                  </b>
                  {c.off.length > 0 && <span className="tank-change-off">{fmt(t.tanksRemoving, { list: c.off.map((n) => `${t.tank} ${n}`).join(', ') })}</span>}
                  {c.on.length > 0 && <span className="tank-change-on">{fmt(t.tanksAdding, { list: c.on.map((n) => `${t.tank} ${n}`).join(', ') })}</span>}
                </li>
              );
            })}
          </ul>
          <p className="sheet-text muted">{t.pinHint}</p>
          <input
            className="input input-lg num pin-input"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            maxLength={8}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            autoFocus
          />
          <button className="btn btn-primary btn-lg" disabled={pin.length < 4 || busy}>
            {t.tanksSave}
          </button>
        </form>
        )}
      </Sheet>
    </section>
  );
}

// ---------------------------------------------------------------- alarm test: Aqiq test branch and the training center
export const VOICE_TEST_STORES = ['RIY002', 'RIYTC'];
export interface AlarmTest {
  slots: SlotDef[];
  tanks: (slot: string) => number[];
  active: Batch[];
  set: (slot: string, tank: number, secondsLeft: number) => void;
  clear: () => void;
}

function AlarmTestCard({ test }: { test: AlarmTest }) {
  const { t } = useI18n();
  const [now, setNow] = useState(nowMs());
  useEffect(() => {
    const i = setInterval(() => setNow(nowMs()), 1000);
    return () => clearInterval(i);
  }, []);
  const left = (slot: string, tank: number) => {
    const b = test.active.find((x) => x.s === slot && (x.k ?? 1) === tank);
    if (!b) return '';
    const s = Math.round((b.x - now) / 1000);
    return s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left` : 'expired';
  };
  return (
    <section className="card voice-test">
      <h2 className="card-title">Alarm test (temporary)</h2>
      <p className="card-text">
        <b>5:30</b> starts a test countdown with 5 min 30 s left: the 5-minute warning is spoken when it reaches 5:00. <b>0:05</b> leaves 5 seconds: then the expiry alarm sounds. The countdown shows on the Board. Test timers stay on this tablet and are not saved in the log.
      </p>
      <div className="setting">
        <span className="muted small">{test.active.length ? `${test.active.length} test timer${test.active.length > 1 ? 's' : ''} running` : 'No test timers'}</span>
        <button className="btn btn-ghost" onClick={test.clear} disabled={!test.active.length}>
          Clear tests
        </button>
      </div>
      <ul className="voice-list">
        {test.slots.flatMap((d) => {
          const l = slotLabel(t, d.slot);
          const name = d.group === 'espresso' ? `${l.group} ${l.item}` : `${l.group} · ${l.item}`;
          const tanks = d.kind === 'drip' ? test.tanks(d.slot) : [1];
          return tanks.map((k) => (
            <li key={`${d.slot}#${k}`}>
              <span>
                {name}
                {d.kind === 'drip' && tanks.length > 1 ? ` · ${t.tank} ${k}` : ''}
                <small className="muted"> {left(d.slot, k)}</small>
              </span>
              <button className="btn btn-ghost voice-btn" data-kind="soon" onClick={() => test.set(d.slot, k, 330)}>
                5:30
              </button>
              <button className="btn btn-ghost voice-btn" data-kind="exp" onClick={() => test.set(d.slot, k, 5)}>
                0:05
              </button>
            </li>
          ));
        })}
      </ul>
    </section>
  );
}
