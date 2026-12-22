// Compares the waste report stores fill in by hand (Excel) with the waste recorded in the app.
// Pure functions: the admin page reads the file in the browser and passes the cells in.
import { BEAN_KEYS, beanOf, slotDripTenths, thrownTenths, type BeanKey } from './config';

/** One line of the report. */
export interface ReportLine {
  day: string; // YYYY-MM-DD
  store: string; // as written, e.g. "B01 Tahlia"
  code: string; // as written, e.g. "RIY031"
  bean: BeanKey;
  grams: number;
  sar: number | null;
}
export interface ParsedReport {
  lines: ReportLine[];
  /** Rows that could not be used, with the Excel row number. */
  skipped: { row: number; why: string }[];
}

const text = (v: unknown) => String(v ?? '').trim();
const HEADERS = {
  day: /^date$/i,
  store: /^(store|store name|branch)$/i,
  bean: /^(bean|item)$/i,
  kg: /^wasted \(?kg\)?$/i,
  sar: /^value \(?sar\)?$/i,
  code: /^store code$/i,
};
type Field = keyof typeof HEADERS;

function reportDay(v: unknown): string | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text(v));
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text(v)); // day first
  const s = iso ? iso[0] : dmy ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}` : '';
  const d = s ? new Date(s + 'T00:00:00Z') : null;
  return d && !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

function reportBean(v: unknown): BeanKey | null {
  const s = text(v).toLowerCase();
  return BEAN_KEYS.find((b) => s.includes(b)) ?? null;
}

const amount = (v: unknown) => (typeof v === 'number' ? v : text(v) ? Number(text(v).replace(/,/g, '')) : NaN);

/** Reads the sheet's cells. Returns null when the columns are not the ones of the waste report. */
export function parseReport(rows: unknown[][]): ParsedReport | null {
  let at = -1;
  const col: Partial<Record<Field, number>> = {};
  for (let i = 0; i < Math.min(rows.length, 15) && at < 0; i++) {
    const found: Partial<Record<Field, number>> = {};
    (rows[i] ?? []).forEach((c, j) => {
      for (const f of Object.keys(HEADERS) as Field[]) if (HEADERS[f].test(text(c))) found[f] ??= j;
    });
    if (found.day != null && found.store != null && found.bean != null && found.kg != null) {
      at = i;
      Object.assign(col, found);
    }
  }
  if (at < 0) return null;
  const out: ParsedReport = { lines: [], skipped: [] };
  for (let i = at + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const get = (f: Field) => (col[f] == null ? undefined : r[col[f]]);
    if ((Object.keys(col) as Field[]).every((f) => !text(get(f)))) continue;
    const skip = (why: string) => out.skipped.push({ row: i + 1, why });
    const store = text(get('store'));
    const code = text(get('code')).toUpperCase();
    if (!store && !code) {
      skip('no store'); // e.g. a totals row
      continue;
    }
    const day = reportDay(get('day'));
    const bean = reportBean(get('bean'));
    const kg = amount(get('kg'));
    if (!day) skip('date not readable');
    else if (!bean) skip(`unknown bean "${text(get('bean'))}"`);
    else if (!Number.isFinite(kg) || kg < 0) skip('weight not readable');
    else {
      const sar = amount(get('sar'));
      out.lines.push({ day, store, code, bean, grams: kg * 1000, sar: Number.isFinite(sar) ? sar : null });
    }
  }
  return out;
}

export interface MatchStore {
  id: number;
  code: string;
  name: string;
  syrve_code: string;
}
export type MatchHow = 'code' | 'number' | 'name';

const bNumber = (s: string) => {
  const m = /^B0*(\d+)\b/i.exec(s.trim());
  return m ? `B${m[1]}` : '';
};
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** "B126 Ubhor" → "ubhor"; "Jeddah, Ubhor" → "ubhor" (the app puts the city first). */
const reportName = (s: string) => plain(s.trim().replace(/^B\d+\s*/i, ''));
const appName = (s: string) => plain(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s);

/**
 * Finds the app store of a report line: by store code; else by B number when the name agrees too; else by a name only
 * one store has. A B number alone is not enough: the report's B126 is Ubhor, the app's B126 is Jabal Al Nour.
 */
export function matchStore(line: { store: string; code: string }, stores: MatchStore[]): { store: MatchStore; how: MatchHow } | null {
  const byCode = line.code && stores.find((s) => s.code.toUpperCase() === line.code);
  if (byCode) return { store: byCode, how: 'code' };
  const name = reportName(line.store);
  if (!name) return null;
  const named = stores.filter((s) => appName(s.name) === name);
  const b = bNumber(line.store);
  const byNumber = b && named.find((s) => bNumber(s.syrve_code) === b);
  if (byNumber) return { store: byNumber, how: 'number' };
  return named.length === 1 ? { store: named[0], how: 'name' } : null;
}

/** slot → [ml, discards, batches, dose1, dose2, thrown 0.1 g, service dose1, service dose2] (as /api/admin/waste) */
export type Slots = Record<string, number[]>;

/** Coffee weight (grams) wasted per bean, by the same rules as the Bean waste tab. */
export function appGrams(slots: Slots): Record<BeanKey, number> {
  const g = { espresso: 0, ethiopian: 0, brazilian: 0 };
  for (const [slot, v] of Object.entries(slots))
    g[beanOf(slot)] += (slot.startsWith('espresso') ? (v[5] ?? 0) + thrownTenths(v[6], v[7]) : slotDripTenths(slot, v[0] ?? 0)) / 10;
  return g;
}

/** One store on one day. Missing sides are null (not the same as zero waste). */
export interface StoreDay {
  sid: number;
  day: string;
  rep: Partial<Record<BeanKey, number>> | null; // null = store is not in the report that day
  app: Record<BeanKey, number> | null; // null = store logged nothing in the app that day
}

export interface Comparison {
  storeDays: StoreDay[];
  /** Report stores that are not in the app (left out of the comparison). */
  unmatched: { store: string; code: string; grams: number }[];
  /** Matched without the store code, to be checked by a person. */
  loose: { store: string; code: string; to: MatchStore; how: MatchHow }[];
  /** SAR per gram, from the report's own values. */
  price: Partial<Record<BeanKey, number>>;
}

export function compareReport(lines: ReportLine[], days: Record<string, Record<string, Slots>>, allStores: MatchStore[]): Comparison {
  const map = new Map<string, StoreDay>();
  const at = (sid: number, day: string) => {
    const k = `${day}|${sid}`;
    if (!map.has(k)) map.set(k, { sid, day, rep: null, app: null });
    return map.get(k)!;
  };
  const unmatched = new Map<string, Comparison['unmatched'][number]>();
  const loose = new Map<string, Comparison['loose'][number]>();
  const cost: Record<string, { g: number; sar: number }> = {};
  for (const l of lines) {
    if (l.sar != null && l.grams > 0) {
      const c = (cost[l.bean] ??= { g: 0, sar: 0 });
      c.g += l.grams;
      c.sar += l.sar;
    }
    const key = `${l.code}|${l.store}`;
    const m = matchStore(l, allStores);
    if (!m) {
      const u = unmatched.get(key) ?? { store: l.store, code: l.code, grams: 0 };
      u.grams += l.grams;
      unmatched.set(key, u);
      continue;
    }
    if (m.how !== 'code') loose.set(key, { store: l.store, code: l.code, to: m.store, how: m.how });
    const sd = at(m.store.id, l.day);
    sd.rep ??= {};
    sd.rep[l.bean] = (sd.rep[l.bean] ?? 0) + l.grams;
  }
  for (const [day, stores] of Object.entries(days)) for (const [sid, slots] of Object.entries(stores)) at(Number(sid), day).app = appGrams(slots);
  const price: Comparison['price'] = {};
  for (const b of BEAN_KEYS) if (cost[b]?.g) price[b] = cost[b].sar / cost[b].g;
  return { storeDays: [...map.values()], unmatched: [...unmatched.values()], loose: [...loose.values()], price };
}
