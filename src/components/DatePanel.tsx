import { useMemo, useState } from 'react';
import { IconChevron } from './Icons';
import { useI18n } from '../lib/i18n';

/** Month "YYYY-MM" moved by n months. */
function shiftMonth(month: string, n: number) {
  const d = new Date(month + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}

/**
 * Inline month calendar (no native <input type="date">, which looks different on every browser and tablet).
 * Days are "YYYY-MM-DD" in store time; week starts on Sunday. Remount (change `key`) to jump to another month.
 */
export function DatePanel({ value, focus, min, max, presets, onSelect }: { value: string; focus: string; min: string; max: string; presets?: { label: string; day: string }[]; onSelect: (day: string) => void }) {
  const { t, lang } = useI18n();
  const minM = min.slice(0, 7);
  const maxM = max.slice(0, 7);
  const clamp = (m: string) => (m < minM ? minM : m > maxM ? maxM : m);
  const [month, setMonth] = useState(() => clamp((value || focus).slice(0, 7)));

  const locale = lang === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB';
  const title = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-15T12:00:00Z'));
  const weekdays = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { weekday: lang === 'ar' ? 'short' : 'narrow', timeZone: 'UTC' });
    // 2026-11-01 is a Sunday
    return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2026, 10, 1 + i, 12))));
  }, [locale, lang]);
  const cells = useMemo(() => {
    const first = new Date(month + '-01T00:00:00Z');
    const lead = first.getUTCDay();
    const daysIn = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    const out: (string | null)[] = Array(lead).fill(null);
    for (let d = 1; d <= daysIn; d++) out.push(`${month}-${String(d).padStart(2, '0')}`);
    while (out.length % 7) out.push(null);
    return out;
  }, [month]);

  const prevM = clamp(shiftMonth(month, -1));
  const nextM = clamp(shiftMonth(month, 1));
  const prevY = clamp(shiftMonth(month, -12));
  const nextY = clamp(shiftMonth(month, 12));
  const back = lang === 'ar' ? 'right' : 'left';
  const fwd = lang === 'ar' ? 'left' : 'right';

  return (
    <div className="datepanel" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      {!!presets?.length && (
        <div className="cal-quick">
          {presets.map((p) => (
            <button type="button" key={p.label} className="chip" data-active={value === p.day || undefined} disabled={p.day < min || p.day > max} onClick={() => onSelect(p.day)}>
              {p.label}
            </button>
          ))}
        </div>
      )}
      <div className="datepanel-head">
        <button type="button" className="icon-btn" onClick={() => setMonth(prevY)} disabled={prevY === month} aria-label={t.prevYear}>
          <span className="dp-double">
            <IconChevron dir={back} />
            <IconChevron dir={back} />
          </span>
        </button>
        <button type="button" className="icon-btn" onClick={() => setMonth(prevM)} disabled={prevM === month} aria-label={t.prevMonth}>
          <IconChevron dir={back} />
        </button>
        <div className="datepanel-title" aria-live="polite">
          {title}
        </div>
        <button type="button" className="icon-btn" onClick={() => setMonth(nextM)} disabled={nextM === month} aria-label={t.nextMonth}>
          <IconChevron dir={fwd} />
        </button>
        <button type="button" className="icon-btn" onClick={() => setMonth(nextY)} disabled={nextY === month} aria-label={t.nextYear}>
          <span className="dp-double">
            <IconChevron dir={fwd} />
            <IconChevron dir={fwd} />
          </span>
        </button>
      </div>
      <div className="cal-week" aria-hidden>
        {weekdays.map((w, i) => (
          <span key={i}>{w}</span>
        ))}
      </div>
      <div className="cal-grid" role="grid">
        {cells.map((d, i) =>
          d ? (
            <button
              type="button"
              key={d}
              className="cal-day num"
              data-selected={d === value || undefined}
              disabled={d < min || d > max}
              onClick={() => onSelect(d)}
              aria-label={d}
              aria-pressed={d === value}
            >
              <span>{Number(d.slice(8))}</span>
            </button>
          ) : (
            <span key={i} className="cal-empty" />
          ),
        )}
      </div>
    </div>
  );
}
