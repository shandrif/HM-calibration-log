import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DateRange, lastDays, type Range } from './DateRange';
import { adminApi, type AdminStore } from '../lib/api';
import { WATER_PPM, WATER_TDS_STORES, waterResult } from '../../shared/config';

type Reading = { sid: number; day: string; ppm: number; by: string; at: number };

function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(from + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= to && out.length < 93; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/** Daily water TDS (ppm): one reading a day per store. Testing: only the stores in WATER_TDS_STORES take it. */
export function WaterPanel({ stores, today }: { stores: AdminStore[]; today: string }) {
  const [range, setRange] = useState<Range>(() => lastDays(today, 7));
  const [rows, setRows] = useState<Reading[] | null>(null);
  useEffect(() => {
    setRows(null);
    adminApi
      .water(range.from, range.to)
      .then((r) => setRows(r.rows))
      .catch(() => toast.error('Could not load water TDS'));
  }, [range]);

  const days = useMemo(() => daysBetween(range.from, range.to > today ? today : range.to), [range, today]);
  const table = useMemo(() => {
    if (!rows) return [];
    const ids = new Set(rows.map((r) => r.sid));
    return stores
      .filter((s) => WATER_TDS_STORES.includes(s.code) || ids.has(s.id))
      .map((s) => {
        // latest reading of each day counts
        const byDay = new Map<string, Reading>();
        for (const r of rows.filter((x) => x.sid === s.id).sort((a, b) => a.at - b.at)) byDay.set(r.day, r);
        const res = days.map((d) => (byDay.has(d) ? waterResult(byDay.get(d)!.ppm) : null));
        const missed = days.filter((d, i) => !res[i] && d < today).length;
        const out = res.filter((x) => x && x !== 'ok').length;
        const last = [...byDay.values()].sort((a, b) => b.at - a.at)[0];
        const lastRes = last ? waterResult(last.ppm) : null;
        const reasons = [
          lastRes && lastRes !== 'ok' ? `last reading ${lastRes === 'low' ? 'too low' : 'too high'}` : '',
          out >= 2 ? `${out} days out of range` : '',
          missed >= 2 ? `${missed} days not taken` : '',
        ].filter(Boolean);
        return { s, byDay, res, missed, out, last, reasons };
      })
      .sort((a, b) => b.reasons.length - a.reasons.length || a.s.code.localeCompare(b.s.code));
  }, [rows, stores, days, today]);

  return (
    <section className="card">
      <div className="admin-row">
        <h2 className="card-title">
          Water TDS <span className="wt-tag">Testing · {WATER_TDS_STORES.join(', ')}</span>
        </h2>
        <DateRange value={range} today={today} onChange={setRange} />
      </div>
      <p className="muted small">
        Stores enter one reading a day from the coffee machine water line. Good water: {WATER_PPM.min}–{WATER_PPM.max} ppm. A store needs attention when its last
        reading is out of range, it was out of range on 2 or more days, or it skipped 2 or more days.
      </p>
      {!rows ? (
        <p className="muted">Loading…</p>
      ) : !table.length ? (
        <p className="muted">No stores take water TDS yet.</p>
      ) : (
        <div className="wt-table" role="table">
          <div className="wt-tr wt-head" role="row">
            <span>Store</span>
            <span>Daily readings (ppm)</span>
            <span className="num">Taken</span>
            <span className="num">Out of range</span>
            <span>Status</span>
          </div>
          {table.map(({ s, byDay, res, missed, out, reasons }) => (
            <div className="wt-tr" role="row" key={s.id}>
              <span className="waste-name">
                <b>{s.code}</b>
                <small>{s.name}</small>
              </span>
              <span className="wt-days">
                {days.map((d, i) => (
                  <span key={d} className="wt-day" data-res={res[i] ?? (d < today ? 'missed' : 'due')} title={`${d}${byDay.get(d) ? ` · ${byDay.get(d)!.ppm} ppm · ${byDay.get(d)!.by}` : ' · not taken'}`}>
                    <small>{d.slice(8)}</small>
                    <b className="num">{byDay.get(d)?.ppm ?? '–'}</b>
                  </span>
                ))}
              </span>
              <span className="num">
                {days.length - missed - (byDay.has(today) || !days.includes(today) ? 0 : 1)}/{days.length}
              </span>
              <span className="num" data-bad={out || undefined}>{out || '–'}</span>
              <span className="wt-status" data-bad={reasons.length || undefined}>
                {reasons.length ? `Needs attention: ${reasons.join(', ')}` : 'OK'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
