import { useEffect, useState } from 'react';
import { type Water, WATER_PPM, waterResult } from '../../shared/config';
import { useI18n } from '../lib/i18n';
import { clock } from '../lib/time';
import { Sheet } from './Sheet';
import { IconCheck, IconMinus, IconPlus, IconX } from './Icons';

// Daily water TDS reading (ppm). Test stores only until the stores have meters.

/** Board card: today's reading, or a prompt to take it. */
export function WaterCard({ water, onStart }: { water: Water[]; onStart: () => void }) {
  const { t } = useI18n();
  const last = water[water.length - 1];
  const res = last ? waterResult(last.ppm) : null;
  const state = !last ? 'due' : res === 'ok' ? 'passed' : 'failed';
  return (
    <section className="grind-card water-card" data-state={state} aria-label={t.waterTds}>
      <div className="grind-head">
        <span className="grind-icon" aria-hidden>
          <IconDropTds />
        </span>
        <div className="grind-title">
          <b>{t.waterTds}</b>
          <span className="muted num">
            {t.waterToday} · <bdi dir="ltr">{WATER_PPM.min}–{WATER_PPM.max} ppm</bdi>
          </span>
        </div>
      </div>
      <div className="grind-beans">
        <button type="button" className="grind-bean" data-state={state} onClick={onStart}>
          <span className="grind-bean-name">
            {last ? (
              <>
                <span className="num" dir="ltr">{last.ppm} ppm</span>
              </>
            ) : (
              t.waterNotYet
            )}
          </span>
          <span className="grind-bean-state">
            {res === 'ok' && <IconCheck />}
            {res && res !== 'ok' && <IconX />}
            {!last ? t.gcDue : res === 'ok' ? t.waterOk : res === 'low' ? t.waterLow : t.waterHigh}
            {last && <span className="num muted"> · {clock(last.at)}</span>}
          </span>
          {state !== 'passed' && <span className="grind-go">{last ? t.gcRetest : t.waterEnter}</span>}
        </button>
      </div>
    </section>
  );
}

export function WaterSheet({
  open,
  people,
  defaultPerson,
  onClose,
  onSave,
}: {
  open: boolean;
  people: string[];
  defaultPerson: string;
  onClose: () => void;
  onSave: (ppm: number, staff: string) => Promise<Water | null>;
}) {
  const { t } = useI18n();
  const [val, setVal] = useState('');
  const [who, setWho] = useState(defaultPerson);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Water | null>(null);
  useEffect(() => {
    if (!open) return;
    setVal('');
    setWho(defaultPerson);
    setSaved(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const ppm = val.trim() === '' ? null : Number(val);
  const ok = ppm != null && Number.isInteger(ppm) && ppm >= 0 && ppm <= 999;
  const band = ok ? waterResult(ppm!) : undefined;
  const canSave = ok && !!who.trim();
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const w = await onSave(ppm!, who.trim());
    setSaving(false);
    if (w) setSaved(w);
  };
  const step = (d: number) => setVal(String(Math.min(999, Math.max(0, (ppm ?? 150) + d))));
  const res = saved ? waterResult(saved.ppm) : null;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title={t.waterTds}>
      <div className="sheet-body gc">
        {!saved ? (
          <>
            <ol className="gc-howto gc-howto-compact">
              {[t.waterStep1, t.waterStep2, t.waterStep3].map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <div className="gc-tds" data-state={band}>
              <span className="gc-tds-label">{t.waterTds}</span>
              <div className="gc-ch-input">
                <button type="button" className="counter-btn" aria-label="ppm −" onClick={() => step(-5)}>
                  <IconMinus />
                </button>
                <label className="gc-field gc-field-lg">
                  <input
                    className="num"
                    inputMode="numeric"
                    placeholder="150"
                    value={val}
                    onChange={(e) => setVal(e.target.value.replace(/\D/g, '').slice(0, 3))}
                    aria-label={t.waterTds}
                  />
                  <span>ppm</span>
                </label>
                <button type="button" className="counter-btn" aria-label="ppm +" onClick={() => step(5)}>
                  <IconPlus />
                </button>
              </div>
              <span className="gc-tds-target num">
                {t.waterTarget} <bdi dir="ltr">{WATER_PPM.min}–{WATER_PPM.max} ppm</bdi>
              </span>
            </div>
            <div className="gc-who">
              <span>{t.gcDoneBy}</span>
              {people.length > 0 ? (
                <div className="gc-who-chips">
                  {people.map((n) => (
                    <button key={n} type="button" className="chip" data-active={who === n || undefined} aria-pressed={who === n} onClick={() => setWho(n)}>
                      {n}
                    </button>
                  ))}
                </div>
              ) : (
                <input className="input" value={who} maxLength={40} onChange={(e) => setWho(e.target.value)} />
              )}
            </div>
            <div className="gc-actions">
              <button className="btn btn-ghost btn-lg" onClick={onClose}>
                {t.cancel}
              </button>
              <button className="btn btn-primary btn-lg" disabled={!canSave || saving} data-busy={saving || undefined} onClick={() => void save()}>
                {t.gcSave}
              </button>
            </div>
          </>
        ) : (
          <div className="gc-result" data-ok={res === 'ok' || undefined}>
            <div className="gc-verdict">
              <span className="gc-verdict-icon">{res === 'ok' ? <IconCheck /> : <IconX />}</span>
              <div>
                <b>
                  <span className="num" dir="ltr">{saved.ppm} ppm</span> · {res === 'ok' ? t.waterOk : res === 'low' ? t.waterLow : t.waterHigh}
                </b>
                <p>{res === 'ok' ? t.waterOkText : res === 'low' ? t.waterLowText : t.waterHighText}</p>
              </div>
            </div>
            <div className="gc-actions">
              {res !== 'ok' && (
                <button className="btn btn-ghost btn-lg" onClick={() => (setSaved(null), setVal(''))}>
                  {t.gcRetest}
                </button>
              )}
              <button className="btn btn-primary btn-lg" onClick={onClose}>
                {t.gcDone}
              </button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}

function IconDropTds() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3.5c3 3.6 5.5 6.8 5.5 10a5.5 5.5 0 0 1-11 0c0-3.2 2.5-6.4 5.5-10Z" />
      <path d="M9.5 14.5h5M12 12v5" />
    </svg>
  );
}
