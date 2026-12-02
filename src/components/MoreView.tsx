import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type StoreInfo, type Tanks, tankList, packTanks, MAX_TANKS, isNA } from '../../shared/config';
import { api } from '../lib/api';
import { useI18n, fmt, slotLabel } from '../lib/i18n';
import { Sheet } from './Sheet';
import { testSound, playVoiceTest, stopVoiceTest } from '../lib/sound';
import { IconBell, IconGlobe, IconX, IconPlus } from './Icons';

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
}: {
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

      {store.code === VOICE_TEST_STORE && <VoiceTestCard />}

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

// ---------------------------------------------------------------- TEMPORARY: voice test for the Aqiq branch only
const VOICE_TEST_STORE = 'RIY002';
const VOICE_ITEMS: [string, string][] = [
  ['espresso', 'Espresso (one machine)'],
  ['espresso_hot', 'Espresso hot'],
  ['espresso_cold', 'Espresso cold'],
  ...(['hot_drip', 'iced_drip'] as const).flatMap((st) =>
    (['ethiopian', 'brazilian'] as const).flatMap((b) => {
      const name = `${st === 'hot_drip' ? 'Hot drip' : 'Iced drip'} ${b === 'ethiopian' ? 'Ethiopian' : 'Brazilian'}`;
      return [[`${st}_${b}`, name] as [string, string], ...[1, 2, 3, 4, 5, 6].map((n) => [`${st}_${b}_t${n}`, `${name} · tank ${n}`] as [string, string])];
    }),
  ),
];
const VOICE_CLIPS = VOICE_ITEMS.flatMap(([k, name]) => [
  { url: `/voice/soon_${k}.mp3`, name, kind: '5 min' },
  { url: `/voice/expired_${k}.mp3`, name, kind: 'Expired' },
]);

function VoiceTestCard() {
  const [playing, setPlaying] = useState(-1);
  useEffect(() => () => stopVoiceTest(), []);
  const play = (from: number, all: boolean) => {
    if (playing === from && !all) return stopVoiceTest(), setPlaying(-1);
    const list = all ? VOICE_CLIPS.slice(from) : [VOICE_CLIPS[from]];
    void playVoiceTest(list.map((c) => c.url), (i) => setPlaying(i < 0 ? -1 : from + i));
  };
  return (
    <section className="card voice-test">
      <h2 className="card-title">Voice test (temporary)</h2>
      <p className="card-text">Every announcement, one by one. Only this branch sees this card.</p>
      <div className="setting">
        <span className="muted small">{playing >= 0 ? `Playing ${playing + 1} of ${VOICE_CLIPS.length}: ${VOICE_CLIPS[playing].name} · ${VOICE_CLIPS[playing].kind}` : `${VOICE_CLIPS.length} clips`}</span>
        {playing >= 0 ? (
          <button className="btn btn-ghost" onClick={() => (stopVoiceTest(), setPlaying(-1))}>Stop</button>
        ) : (
          <button className="btn btn-ghost" onClick={() => play(0, true)}>Play all</button>
        )}
      </div>
      <ul className="voice-list">
        {VOICE_ITEMS.map(([k, name], r) => (
          <li key={k}>
            <span>{name}</span>
            {[0, 1].map((j) => {
              const i = r * 2 + j;
              return (
                <button key={j} className="btn btn-ghost voice-btn" data-kind={j ? 'exp' : 'soon'} aria-pressed={playing === i} onClick={() => play(i, false)}>
                  {playing === i ? '■' : '▶'} {VOICE_CLIPS[i].kind}
                </button>
              );
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}
