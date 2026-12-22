import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { adminApi, ApiError, type AdminStore } from '../lib/api';
import { addDays } from '../lib/time';
import { BEAN_KEYS, type BeanKey } from '../../shared/config';
import { compareReport, parseReport, type Comparison, type ParsedReport, type StoreDay } from '../../shared/wasteReport';

type GroupBy = 'store' | 'area_manager' | 'day';
type Pair = { rep: number; app: number };
type Sums = Record<BeanKey | 'total', Pair>;

const COLS: (BeanKey | 'total')[] = ['ethiopian', 'brazilian', 'espresso', 'total'];
const LABEL = { ethiopian: 'Ethiopian', brazilian: 'Brazilian', espresso: 'Espresso', total: 'Total' };
const TONE = { ethiopian: 'eth', brazilian: 'bra', espresso: 'esp', total: undefined } as const;
const KEEP_DAYS = 92; // days the app keeps

const kg = (g: number) => `${(g / 1000).toFixed(2)} kg`;
const signed = (n: number, text: string) => (n > 0 ? '+' : n < 0 ? '−' : '') + text;
/** Report minus app: below zero = the store reported less than it recorded in the app. */
const diffKg = (p: Pair) => {
  const d = Math.round((p.rep - p.app) / 10) * 10; // as shown: 0.01 kg
  return signed(d, kg(Math.abs(d)));
};
const diffPct = (p: Pair) => (p.app ? signed(Math.round(((p.rep - p.app) / p.app) * 100), `${Math.abs(Math.round(((p.rep - p.app) / p.app) * 100))}%`) : '');
const tone = (p: Pair) => (Math.abs(p.rep - p.app) < 5 ? undefined : p.rep < p.app ? 'under' : 'over');

function sum(list: StoreDay[]): Sums {
  const s: Sums = { ethiopian: { rep: 0, app: 0 }, brazilian: { rep: 0, app: 0 }, espresso: { rep: 0, app: 0 }, total: { rep: 0, app: 0 } };
  for (const d of list)
    for (const b of BEAN_KEYS)
      for (const k of [b, 'total'] as const) {
        s[k].rep += d.rep?.[b] ?? 0;
        s[k].app += d.app?.[b] ?? 0;
      }
  return s;
}
const missing = (list: StoreDay[]) => {
  const noRep = list.filter((d) => !d.rep).length;
  const noApp = list.filter((d) => !d.app).length;
  const n = (c: number) => `${c} ${c === 1 ? 'day' : 'days'}`;
  return [noRep && `not in report ${n(noRep)}`, noApp && `no app logs ${n(noApp)}`].filter(Boolean).join(' · ');
};

interface Loaded {
  file: string; // '' = the report received automatically
  from: string;
  to: string;
  days: string[]; // dates in the report
  skipped: ParsedReport['skipped'];
  tooOld: number; // lines outside the days the app has
  cmp: Comparison;
}

/** Upload the waste report the stores fill in by hand and compare it with the waste recorded in the app. */
export function ReportVariance({ stores, allStores, today, filterNote }: { stores: AdminStore[]; allStores: AdminStore[]; today: string; filterNote?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [groupBy, setGroupBy] = useState<GroupBy>('store');
  const [both, setBoth] = useState(false);
  const [day, setDay] = useState(''); // '' = every date in the report
  const [open, setOpen] = useState<string | null>(null);

  // the report the scheduled project sends every day: null = not loaded yet
  const [auto, setAuto] = useState<{ day: string; at: number }[] | null>(null);

  const show = useCallback(
    async (file: string, parsed: ParsedReport, pick: string) => {
      const min = addDays(today, -(KEEP_DAYS - 1));
      const lines = parsed.lines.filter((l) => l.day >= min && l.day <= today);
      if (!lines.length) {
        toast.error(`No usable rows. The app has data from ${min} to ${today}.`);
        return;
      }
      const days = [...new Set(lines.map((l) => l.day))].sort();
      const from = days[0];
      const to = days[days.length - 1];
      const app = await adminApi.wasteDaily(from, to);
      // only days the report covers: a gap in the file is not a variance
      const appDays = Object.fromEntries(Object.entries(app.days).filter(([d]) => days.includes(d)));
      setData({ file, from, to, days, skipped: parsed.skipped, tooOld: parsed.lines.length - lines.length, cmp: compareReport(lines, appDays, allStores) });
      setDay(pick);
      setOpen(null);
    },
    [today, allStores],
  );

  const loadAuto = useCallback(async () => {
    setBusy(true);
    try {
      const { days } = await adminApi.wasteReports();
      setAuto(days.map(({ day, at }) => ({ day, at })));
      if (days.length) await show('', { lines: days.flatMap((d) => d.lines), skipped: [] }, days[0].day);
    } catch {
      toast.error('Could not load the automatic report. Reload the page to try again.');
    } finally {
      setBusy(false);
    }
  }, [show]);
  useEffect(() => {
    void loadAuto();
  }, [loadAuto]);

  const load = async (file: File) => {
    setBusy(true);
    toast.dismiss();
    try {
      const { default: ExcelJS } = await import('exceljs');
      const wb = new ExcelJS.Workbook();
      try {
        await wb.xlsx.load(await file.arrayBuffer());
      } catch {
        toast.error('Could not open this file. Save it as an Excel workbook (.xlsx) and try again.');
        return;
      }
      let parsed: ParsedReport | null = null;
      for (const ws of wb.worksheets) {
        const rows: unknown[][] = [];
        ws.eachRow({ includeEmpty: true }, (r, n) => {
          const cells: unknown[] = [];
          r.eachCell({ includeEmpty: true }, (c, j) => (cells[j - 1] = c.value instanceof Date ? c.value : typeof c.value === 'object' && c.value ? (c.result ?? c.text) : c.value));
          rows[n - 1] = cells;
        });
        parsed = parseReport(rows);
        if (parsed) break;
      }
      if (!parsed) {
        toast.error('This is not the waste report: columns Date, Store, Bean and Wasted (kg) were not found.');
        return;
      }
      await show(file.name, parsed, '');
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 401 ? 'You were signed out. Reload the page and sign in again.' : 'Could not compare the report. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const byId = useMemo(() => new Map(stores.map((s) => [s.id, s])), [stores]);
  const all = useMemo(() => (data ? data.cmp.storeDays.filter((d) => byId.has(d.sid) && (!day || d.day === day)) : []), [data, byId, day]);
  const list = useMemo(() => (both ? all.filter((d) => d.rep && d.app) : all), [all, both]);
  const rows = useMemo(() => {
    const groups = new Map<string, StoreDay[]>();
    for (const d of list) {
      const key = groupBy === 'store' ? String(d.sid) : groupBy === 'day' ? d.day : (byId.get(d.sid)!.area_manager || 'Unassigned').trim();
      groups.set(key, [...(groups.get(key) ?? []), d]);
    }
    const out = [...groups].map(([key, days]) => {
      const s = groupBy === 'store' ? byId.get(Number(key))! : null;
      return {
        key,
        label: s ? s.name : key,
        sub: s ? [s.code, s.syrve_code !== s.code && s.syrve_code, s.area_manager].filter(Boolean).join(' · ') : `${new Set(days.map((d) => d.sid)).size} stores`,
        days: days.sort((a, b) => a.day.localeCompare(b.day)),
        sums: sum(days),
      };
    });
    const gap = (r: (typeof out)[number]) => Math.abs(r.sums.total.rep - r.sums.total.app);
    return out.sort((a, b) => (groupBy === 'day' ? a.key.localeCompare(b.key) : gap(b) - gap(a) || a.label.localeCompare(b.label)));
  }, [list, groupBy, byId]);

  // the dates shown: the picked one, or the whole report
  const from = day || data?.from;
  const to = day || data?.to;
  const period = from === to ? from! : `${from} → ${to}`;
  const total = sum(list);
  const sar = (s: Sums) => BEAN_KEYS.reduce((a, b) => a + (s[b].rep - s[b].app) * (data?.cmp.price[b] ?? 0), 0);
  const priced = !!data && BEAN_KEYS.every((b) => data.cmp.price[b] != null || total[b].rep + total[b].app === 0);
  const sarText = (n: number) => signed(Math.round(n), `${Math.abs(Math.round(n)).toLocaleString('en-US')} SAR`);
  const groupName = groupBy === 'store' ? 'Store' : groupBy === 'day' ? 'Day' : 'Area manager';

  const exportXlsx = async () => {
    if (!data) return;
    const { vBars } = await import('./charts');
    const { exportReport } = await import('./xlsx');
    const k = (g: number) => Math.round(g) / 1000;
    const cells = (s: Sums) =>
      Object.fromEntries(COLS.flatMap((b) => [[`${b}R`, k(s[b].rep)], [`${b}A`, k(s[b].app)], [`${b}V`, k(s[b].rep - s[b].app)]]));
    const beanCols = COLS.flatMap((b) => [
      { header: `${LABEL[b]} report kg`, key: `${b}R`, fmt: '#,##0.000', width: 13 },
      { header: `${LABEL[b]} app kg`, key: `${b}A`, fmt: '#,##0.000', width: 13 },
      { header: `${LABEL[b]} variance kg`, key: `${b}V`, fmt: '+#,##0.000;[Red]-#,##0.000;0', width: 13 },
    ]);
    const sarCol = priced ? [{ header: 'Variance SAR', key: 'sar', fmt: '+#,##0.00;[Red]-#,##0.00;0', width: 13 }] : [];
    await exportReport({
      file: `HM-waste-variance-${from}-to-${to}.xlsx`,
      title: 'Waste report vs app',
      period,
      filters: [filterNote, both && 'only days in both'].filter(Boolean).join(' · ') || undefined,
      kpis: COLS.map((b) => ({
        label: `${LABEL[b]} variance`,
        value: diffKg(total[b]),
        sub: `Report ${kg(total[b].rep)} · App ${kg(total[b].app)}`,
        tone: TONE[b] ?? 'plain',
      })),
      charts: [
        vBars({
          title: 'Report vs app',
          sub: 'Coffee weight by bean',
          labels: BEAN_KEYS.map((b) => LABEL[b]),
          series: [
            { name: 'Report', color: '#6E665C', values: BEAN_KEYS.map((b) => total[b].rep) },
            { name: 'App', color: '#84C6B2', values: BEAN_KEYS.map((b) => total[b].app) },
          ],
          fmt: kg,
          h: 260,
        }),
      ],
      notes: [
        'Variance = report − app. Below zero: the store reported less than it recorded in the app.',
        'App waste is coffee weight: drip hot 1 L = 70 g, iced 3 L = 280 g; espresso dose 1 = 18.8 g, dose 2 = 25.8 g per shot thrown.',
        ...(priced ? ["SAR uses the report's own value per kg for each bean."] : []),
        ...(data.cmp.unmatched.length ? [`Left out, not in the app: ${data.cmp.unmatched.map((u) => u.store).join(', ')}.`] : []),
      ],
      sheets: [
        {
          name: `By ${groupName.toLowerCase()}`,
          title: `Variance by ${groupName.toLowerCase()} · ${period}`,
          columns: [{ header: groupName, key: 'name', width: 30 }, { header: 'Detail', key: 'sub', width: 34 }, ...beanCols, ...sarCol, { header: 'Missing', key: 'note', width: 34 }],
          rows: rows.map((r) => ({ name: r.label, sub: r.sub, ...cells(r.sums), sar: sar(r.sums), note: missing(r.days) })),
        },
        {
          name: 'Store by day',
          title: `Every store and day · ${period}`,
          columns: [{ header: 'Store', key: 'name', width: 30 }, { header: 'Code', key: 'code', width: 12 }, { header: 'Area manager', key: 'am', width: 24 }, { header: 'Date', key: 'day', width: 13 }, ...beanCols, ...sarCol, { header: 'Missing', key: 'note', width: 22 }],
          rows: [...list]
            .sort((a, b) => byId.get(a.sid)!.name.localeCompare(byId.get(b.sid)!.name) || a.day.localeCompare(b.day))
            .map((d) => {
              const s = byId.get(d.sid)!;
              const one = sum([d]);
              return { name: s.name, code: s.code, am: s.area_manager, day: d.day, ...cells(one), sar: sar(one), note: !d.rep ? 'Not in report' : !d.app ? 'No app logs' : '' };
            }),
        },
      ],
    });
  };

  const yesterday = addDays(today, -1);
  const stamp = (ms: number) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const noRep = all.filter((d) => !d.rep).length;
  const noApp = all.filter((d) => !d.app).length;

  return (
    <section className="card">
      <div className="admin-row">
        <h2 className="card-title">Store report vs app</h2>
        <input
          ref={input}
          type="file"
          accept=".xlsx"
          hidden
          aria-label="Waste report file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = ''; // the same file can be picked again after a correction
            if (f) void load(f);
          }}
        />
        {data && data.days.length > 1 && (
          <select className="input select var-date" aria-label="Date" value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="">All dates ({data.days.length})</option>
            {data.days.map((d) => (
              <option key={d} value={d}>
                {new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}
              </option>
            ))}
          </select>
        )}
        {data && (
          <button className="btn btn-ghost" onClick={() => void exportXlsx().catch(() => toast.error('Could not export'))}>
            Export Excel
          </button>
        )}
        {data?.file && !!auto?.length && (
          <button className="btn btn-ghost" disabled={busy} onClick={() => void loadAuto()}>
            Back to automatic report
          </button>
        )}
        <button className={data ? 'btn btn-ghost' : 'btn btn-primary'} disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Loading…' : data ? 'Upload a report' : 'Upload waste report'}
        </button>
      </div>

      {auto && (
        <p className="var-auto" data-late={!auto.some((d) => d.day === yesterday) || undefined}>
          {auto.length > 0 && <>Automatic report last received {stamp(Math.max(...auto.map((d) => d.at)))}. </>}
          {!auto.some((d) => d.day === yesterday) && <b>Yesterday ({yesterday}) has not been received yet.</b>}
        </p>
      )}

      {!data ? (
        <p className="empty">{busy || !auto ? 'Loading…' : 'The daily report is compared with the app here as soon as it arrives. You can also upload the bean wastage Excel; an uploaded file stays on this device.'}</p>
      ) : (
        <>
          <p className="muted small var-file">
            {data.file || 'Automatic report'} · {period}
            {to === today && ' · today is not finished yet'}
            {filterNote && <> · filtered: {filterNote}</>}
          </p>
          <div className="waste-totals">
            {COLS.map((b) => (
              <div className="waste-total" data-tone={TONE[b]} key={b}>
                <div className="waste-total-label">
                  {TONE[b] && <i className={`dot-${TONE[b]}`} />} {LABEL[b]}
                </div>
                <div className="waste-total-value num">{diffKg(total[b])}</div>
                <div className="waste-total-sub num">
                  Report {kg(total[b].rep)} · App {kg(total[b].app)}
                  {b === 'total' && priced && <> · {sarText(sar(total))}</>}
                </div>
              </div>
            ))}
          </div>
          <p className="muted small var-file">
            Variance = report − app. <b className="var-under">Minus</b>: the store reported less than it recorded in the app. <b className="var-over">Plus</b>: it reported more.
          </p>

          {(noRep > 0 || noApp > 0 || data.cmp.unmatched.length > 0 || data.cmp.loose.length > 0 || data.skipped.length > 0 || data.tooOld > 0) && (
            <ul className="var-notes">
              {noRep > 0 && <li>{noRep} store days have app logs but no line in the report. {both ? 'They are left out.' : 'They count as 0 kg reported.'}</li>}
              {noApp > 0 && <li>{noApp} store days are in the report but the store logged nothing in the app. {both ? 'They are left out.' : 'They count as 0 kg in the app.'}</li>}
              {data.cmp.unmatched.length > 0 && (
                <li>Not in the app, left out{day && ' (whole file)'}: {data.cmp.unmatched.map((u) => `${u.store} (${u.code || 'no code'}, ${kg(u.grams)})`).join(', ')}</li>
              )}
              {data.cmp.loose.length > 0 && (
                <li>
                  Store code not in the app, matched by name. Please check:{' '}
                  {data.cmp.loose.map((l) => `${l.store} → ${l.to.name} (${l.to.code})`).join('; ')}
                </li>
              )}
              {data.tooOld > 0 && <li>Rows left out: {data.tooOld}. Their dates are outside the {KEEP_DAYS} days the app keeps.</li>}
              {data.skipped.length > 0 && (
                <li>
                  Rows that could not be read ({data.skipped.length}):{' '}
                  {data.skipped.slice(0, 5).map((s) => `row ${s.row} (${s.why})`).join(', ')}
                  {data.skipped.length > 5 && '…'}
                </li>
              )}
            </ul>
          )}

          <div className="admin-row">
            <div className="segmented" aria-label="Group by">
              {(
                [
                  ['store', 'Store'],
                  ['area_manager', 'Area manager'],
                  ['day', 'Day'],
                ] as const
              ).map(([k, label]) => (
                <button key={k} data-active={groupBy === k || undefined} onClick={() => setGroupBy(k)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="segmented" aria-label="Days to include">
              <button data-active={!both || undefined} onClick={() => setBoth(false)}>
                All days
              </button>
              <button data-active={both || undefined} onClick={() => setBoth(true)}>
                Only days in both
              </button>
            </div>
          </div>

          {rows.length === 0 ? (
            <p className="empty">Nothing to compare for these stores.</p>
          ) : (
            <div className="var-scroll">
              <table className="var-table">
                <thead>
                  <tr>
                    <th scope="col">{groupName}</th>
                    {COLS.map((b) => (
                      <th scope="col" key={b}>
                        {LABEL[b]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const isOpen = groupBy === 'store' && open === r.key;
                    const name = (
                      <>
                        <b>{r.label}</b>
                        <small>{r.sub}</small>
                        {groupBy === 'store' && missing(r.days) && <small className="var-missing">{missing(r.days)}</small>}
                      </>
                    );
                    return (
                      <Fragment key={r.key}>
                        <tr>
                          <th scope="row">
                            {groupBy === 'store' ? (
                              <button className="var-name" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.key)}>
                                {name}
                              </button>
                            ) : (
                              <span className="var-name">{name}</span>
                            )}
                          </th>
                          {COLS.map((b) => (
                            <Cell key={b} p={r.sums[b]} pct />
                          ))}
                        </tr>
                        {isOpen &&
                          r.days.map((d) => {
                            const s = sum([d]);
                            return (
                              <tr className="var-day" key={d.day}>
                                <th scope="row">
                                  <span className="var-name">
                                    <span className="num">{d.day}</span>
                                    {(!d.rep || !d.app) && <small className="var-missing">{d.rep ? 'no app logs' : 'not in report'}</small>}
                                  </span>
                                </th>
                                {COLS.map((b) => (
                                  <Cell key={b} p={s[b]} />
                                ))}
                              </tr>
                            );
                          })}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="footnote">Small figures: report / app, in kg.{groupBy === 'store' && ' Tap a store to see each day.'}</p>
        </>
      )}
    </section>
  );
}

function Cell({ p, pct }: { p: Pair; pct?: boolean }) {
  if (!p.rep && !p.app) return <td className="num">–</td>;
  return (
    <td className="num">
      <b className={tone(p) && `var-${tone(p)}`}>{diffKg(p)}</b>
      <small>
        {(p.rep / 1000).toFixed(2)} / {(p.app / 1000).toFixed(2)}
        {pct && diffPct(p) && <> · {diffPct(p)}</>}
      </small>
    </td>
  );
}
