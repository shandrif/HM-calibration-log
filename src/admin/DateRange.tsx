import { addDays } from '../lib/time';

/** Days of data the server keeps (nightly cleanup deletes anything older). */
const KEEP_DAYS = 92;

export interface Range {
  from: string;
  to: string;
}

export const lastDays = (today: string, days: number): Range => ({ from: addDays(today, -(days - 1)), to: today });

/**
 * From / To day picker for admin reports: one day (From = To) or any span within the kept 92 days.
 * The quick buttons only fill in the two dates.
 */
export function DateRange({ value, today, onChange }: { value: Range; today: string; onChange: (r: Range) => void }) {
  const min = addDays(today, -(KEEP_DAYS - 1));
  const yesterday = addDays(today, -1);
  const quick: { label: string; r: Range }[] = [
    { label: 'Today', r: { from: today, to: today } },
    { label: 'Yesterday', r: { from: yesterday, to: yesterday } },
    { label: '7 days', r: lastDays(today, 7) },
    { label: '30 days', r: lastDays(today, 30) },
  ];
  const clamp = (d: string) => (d < min ? min : d > today ? today : d);
  // keep From <= To: moving one past the other moves both
  const setFrom = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const from = clamp(d);
    onChange({ from, to: from > value.to ? from : value.to });
  };
  const setTo = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const to = clamp(d);
    onChange({ from: to < value.from ? to : value.from, to });
  };

  return (
    <div className="date-range">
      <label>
        <span>From</span>
        <input className="input num" type="date" value={value.from} min={min} max={today} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label>
        <span>To</span>
        <input className="input num" type="date" value={value.to} min={min} max={today} onChange={(e) => setTo(e.target.value)} />
      </label>
      <div className="segmented" aria-label="Quick ranges">
        {quick.map((q) => (
          <button
            key={q.label}
            type="button"
            data-active={(q.r.from === value.from && q.r.to === value.to) || undefined}
            onClick={() => onChange(q.r)}
          >
            {q.label}
          </button>
        ))}
      </div>
    </div>
  );
}
