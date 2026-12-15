// Single source of truth for stations, timings and value formats (used by the Worker and the web app).

export const BREW_MS = 5.5 * 60 * 1000; // every drip batch brews for 5:30
export const SOON_MS = 5 * 60 * 1000; // "expiring soon" window
export const UNDO_MS = 2 * 60 * 1000; // quick undo after Start
export const GEOFENCE_DEFAULT_M = 500;

export type Station = 'espresso_hot' | 'espresso_cold' | 'espresso' | 'hot_drip' | 'iced_drip';
export type Bean = 'ethiopian' | 'brazilian';
export type EspressoMode = 'pair' | 'single';

export interface SlotDef {
  slot: string; // unique key, e.g. "hot_drip:ethiopian"
  station: Station;
  bean?: Bean;
  group: 'espresso' | 'hot_drip' | 'iced_drip';
  brewMs: number;
  lifeMs: number; // counted after brewing finishes
  kind: 'drip' | 'espresso';
}

const H = 60 * 60 * 1000;
const M = 60 * 1000;

export const BEANS: Bean[] = ['ethiopian', 'brazilian'];

export function slotsFor(mode: EspressoMode): SlotDef[] {
  const espresso: SlotDef[] =
    mode === 'single'
      ? [{ slot: 'espresso', station: 'espresso', group: 'espresso', brewMs: 0, lifeMs: 3 * H, kind: 'espresso' }]
      : [
          { slot: 'espresso_hot', station: 'espresso_hot', group: 'espresso', brewMs: 0, lifeMs: 3 * H, kind: 'espresso' },
          { slot: 'espresso_cold', station: 'espresso_cold', group: 'espresso', brewMs: 0, lifeMs: 3 * H, kind: 'espresso' },
        ];
  const drip = (station: 'hot_drip' | 'iced_drip', lifeMs: number): SlotDef[] =>
    BEANS.map((bean) => ({ slot: `${station}:${bean}`, station, bean, group: station, brewMs: BREW_MS, lifeMs, kind: 'drip' }));
  return [...espresso, ...drip('hot_drip', 30 * M), ...drip('iced_drip', 60 * M)];
}

/** Stores whose espresso calibration lasts longer than the usual 3 hours (store code → hours). */
export const ESPRESSO_LIFE_H: Record<string, number> = { RIY013: 6 };
/** How long one espresso calibration lasts at this store. */
export const espressoLifeH = (code: string) => ESPRESSO_LIFE_H[code.toUpperCase()] ?? 3;

/** Training accounts: practice data only. Left out of every admin report, total and bag lookup. */
export const TRAINING_STORES: string[] = ['RIYTC'];
export const isTraining = (code: string) => TRAINING_STORES.includes(code.toUpperCase());

/** Daily water TDS reading. Only these stores see it while the stores have no meters yet (testing). */
export const WATER_TDS_STORES: string[] = ['RIY002', 'RIYTC'];
export const canWaterTds = (code: string) => WATER_TDS_STORES.includes(code.toUpperCase());
/** Good water for coffee: 100–200 ppm. */
export const WATER_PPM = { min: 100, max: 200 } as const;
export type WaterResult = 'low' | 'ok' | 'high';
export const waterResult = (ppm: number): WaterResult => (ppm < WATER_PPM.min ? 'low' : ppm > WATER_PPM.max ? 'high' : 'ok');
/** A meter reading the app accepts at all (anything else is a typing mistake). */
export const isValidPpm = (ppm: unknown): ppm is number => typeof ppm === 'number' && Number.isInteger(ppm) && ppm >= 0 && ppm <= 999;
/** One water TDS reading. */
export interface Water {
  id: string;
  d: string; // store day
  ppm: number;
  n: string; // staff
  at: number;
}

export const ALL_SLOTS: SlotDef[] = [...slotsFor('pair'), ...slotsFor('single').filter((s) => s.slot === 'espresso')];

export function slotDef(slot: string): SlotDef | undefined {
  return ALL_SLOTS.find((s) => s.slot === slot);
}

/** Grinder setting "6:30" is stored as 630. The right-hand part is 00–95 in steps of 5. */
export function isValidDose(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 99995 && (v % 100) % 5 === 0;
}
export function formatDose(v: number | null | undefined): string {
  if (v == null) return '–';
  return `${Math.floor(v / 100)}:${String(v % 100).padStart(2, '0')}`;
}
export function stepDose(v: number, part: 'major' | 'minor', dir: 1 | -1): number {
  if (part === 'major') return Math.max(0, v + dir * 100);
  const next = v + dir * 5;
  return next < 0 ? 0 : next; // carries naturally: 6:95 + 5 = 7:00
}
// note: 695 + 5 = 700 → "7:00" and 700 - 5 = 695 → "6:95" because minor is always a multiple of 5 below 100.

/** Espresso shots thrown while calibrating (per dose). */
export const MAX_THROWN = 50;
/**
 * Drip waste is recorded in millilitres of brewed coffee and reported as coffee weight.
 * Hot drip: 70 g of coffee per litre. Iced drip is brewed stronger: 280 g for 3 litres.
 */
export const DRIP_G_PER_L = 70;
export const ICED_DRIP_G = { grams: 280, litres: 3 } as const;
/** True for an iced drip item (slot 'iced_drip:…'). */
export const isIcedSlot = (slot: string) => slot.startsWith('iced_drip');
/** Brewed drip (ml) → coffee weight in tenths of a gram; iced drip uses the iced recipe. */
export function dripTenths(ml: number, iced = false): number {
  return iced ? Math.round((ml * ICED_DRIP_G.grams * 10) / (ICED_DRIP_G.litres * 1000)) : Math.round((ml * DRIP_G_PER_L) / 100);
}
/** Coffee weight (tenths of a gram) of drip thrown for one item (slot). */
export const slotDripTenths = (slot: string, ml: number) => dripTenths(ml, isIcedSlot(slot));

/** Coffee weight of one shot, in tenths of a gram (18.8 g and 25.8 g). */
export const DOSE_TENTHS_G = { d1: 188, d2: 258 } as const;
/** Total coffee thrown, in tenths of a gram (stored as an integer to avoid rounding drift). */
export function thrownTenths(w1 = 0, w2 = 0): number {
  return w1 * DOSE_TENTHS_G.d1 + w2 * DOSE_TENTHS_G.d2;
}
/** 82.2 g, or 1.25 kg from 1000 g. Input in tenths of a gram. */
export function gramsParts(tenths: number, lang: 'en' | 'ar' = 'en'): { value: string; unit: string } {
  const g = tenths / 10;
  const [gU, kgU] = lang === 'ar' ? ['غ', 'كغ'] : ['g', 'kg'];
  if (g >= 1000) return { value: (g / 1000).toFixed(2).replace(/\.?0+$/, ''), unit: kgU };
  return { value: Number.isInteger(g) ? String(g) : g.toFixed(1), unit: gU };
}
export function formatGrams(tenths: number, lang: 'en' | 'ar' = 'en'): string {
  const { value, unit } = gramsParts(tenths, lang);
  return `${value} ${unit}`;
}
export function isValidThrown(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_THROWN;
}

/** Discard amount stored in millilitres. Quick picks are ¼, ½, ¾ L; "Other" steps by 0.25 L. */
export const DISCARD_QUICK_ML = [250, 500, 750];
export function isValidDiscard(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 50000 && v % 250 === 0;
}

/** One batch as stored inside the per-store-per-day JSON row (short keys keep rows small). */
export interface Batch {
  id: string;
  s: string; // slot
  t: number; // started (server ms)
  r: number; // ready (brew done)
  x: number; // expires
  n: string; // staff name
  d1?: number; // espresso dose 1
  d2?: number; // espresso dose 2
  w1?: number; // espresso: dose 1 shots thrown during calibration
  w2?: number; // espresso: dose 2 shots thrown during calibration
  wg?: number; // espresso: coffee thrown, tenths of a gram (w1 × 18.8 g + w2 × 25.8 g at the time of logging)
  s1?: number; // espresso: dose 1 shots thrown later, during service (bad shots)
  s2?: number; // espresso: dose 2 shots thrown during service
  st?: number[]; // espresso: time of each shot thrown during service (for the recalibrate prompt)
  bn?: string; // bean batch (lot) number in use when this was logged
  k?: number; // drip tank number (1, 2, 3…); missing = tank 1
  dl?: number; // ml discarded from the previous batch of this slot
  v?: number; // voided at
  m?: number; // distance from store (m) when logged
  nl?: 1; // logged without a location (device did not share it)
  e?: number; // tank emptied (reset to 00:00) at this time: the batch ends early
}

/** Beans that carry a batch (lot) number. Hot and cold espresso share one espresso batch;
 * hot and iced drip share the batch of their origin. */
export type BeanKey = 'espresso' | 'ethiopian' | 'brazilian';
export const BEAN_KEYS: BeanKey[] = ['espresso', 'ethiopian', 'brazilian'];
export function beanOf(slot: string): BeanKey {
  if (slot.startsWith('espresso')) return 'espresso';
  return slot.endsWith(':brazilian') ? 'brazilian' : 'ethiopian';
}
export interface BeanBatch {
  cur: string; // current batch number ('' = not set)
  recent: string[]; // previously used, newest first
  at: number;
  by: string;
  prod?: string; // production date of the bag in use (YYYY-MM-DD)
  exp?: string; // expiry date of the bag in use (YYYY-MM-DD)
}
/** Letters, digits and - _ / . — up to 30 characters, stored upper-case. */
export function normalizeBatch(v: unknown): string | null {
  const s = String(v ?? '').trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-Z0-9][A-Z0-9\-_/.]{0,29}$/.test(s) ? s : null;
}

/**
 * Production day encoded in a roastery batch code, e.g. "EGB02K26M0475-4" = 02, K (11th letter = November), 26 -> "2026-11-02".
 * Null when the code doesn't follow that pattern (older codes such as "BSR09M048-2" carry no month or year).
 */
export function batchCodeDay(batch: string): string | null {
  const m = /^[A-Z]{2,4}(\d{2})([A-L])(\d{2})[A-Z]/.exec(batch);
  if (!m) return null;
  const day = Number(m[1]);
  const month = m[2].charCodeAt(0) - 64;
  const year = 2000 + Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (day < 1 || d.getUTCMonth() !== month - 1) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Stores that see Scan bag label while it is being tested (store codes). Empty = every store. */
export const SCAN_TEST_STORES: string[] = [];
export const canScanBag = (code: string) => !SCAN_TEST_STORES.length || SCAN_TEST_STORES.includes(code);

const TO_DIGIT: Record<string, string> = { O: '0', D: '0', Q: '0', U: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' };
const TO_LETTER: Record<string, string> = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '6': 'G', '8': 'B' };
const editDistance1 = (a: string, b: string) => a.length === b.length && [...a].filter((ch, i) => ch !== b[i]).length === 1;

/**
 * Clean a batch code read from a label photo, using the roastery code layout:
 * 3 letters (bean), 2-digit day, month letter A-L, 2-digit year, shift M/E, 3-4 digits, dash, number (e.g. EGB02K26M0475-4);
 * older codes: 3 letters, 2-digit day, shift, 3 digits, dash, number (BSR09M048-2).
 * Characters the reader mixes up (0/O, 6/G, 8/B, ...) are set by their position, and a bean prefix one letter away from a
 * prefix the stores already use is snapped to it (E6B -> EGB); a prefix that is already in use is never changed.
 * Anything not in that layout is returned as read.
 */
export function cleanScannedBatch(read: string, beanPrefixes: string[] = [], allPrefixes: string[] = beanPrefixes): string {
  const s = read.toUpperCase().replace(/\s+/g, '').replace(/[_–—]/g, '-');
  const m = /^([A-Z0-9]{3})([A-Z0-9]{2,12})-([A-Z0-9]{1,3})$/.exec(s);
  if (!m) return s.replace(/O/g, '0');
  let prefix = [...m[1]].map((ch) => TO_LETTER[ch] ?? ch).join('');
  // a prefix some bean already uses is kept as read (EGB scanned as Ethiopian must stay EGB: the wrong bag was scanned);
  // otherwise snap to a prefix one letter away, this bean's first
  if (!allPrefixes.includes(prefix)) prefix = beanPrefixes.find((k) => editDistance1(k, prefix)) ?? allPrefixes.find((k) => editDistance1(k, prefix)) ?? prefix;
  const mid = [...m[2]];
  const digit = (i: number) => (mid[i] = TO_DIGIT[mid[i]] ?? mid[i]);
  const letter = (i: number) => (mid[i] = TO_LETTER[mid[i]] ?? mid[i]);
  // positions inside the middle part: DD L YY S NNNN (new) or DD S NNN (old)
  if (mid.length >= 8) {
    [0, 1, 3, 4].forEach(digit);
    [2, 5].forEach(letter);
    for (let i = 6; i < mid.length; i++) digit(i);
  } else if (mid.length >= 5) {
    [0, 1].forEach(digit);
    letter(2);
    for (let i = 3; i < mid.length; i++) digit(i);
  } else mid.forEach((_, i) => digit(i));
  const tail = [...m[3]].map((ch) => TO_DIGIT[ch] ?? ch).join('');
  return `${prefix}${mid.join('')}-${tail}`;
}

/** "02/11/2026" (day first, as printed on the bags) -> "2026-11-02"; '' when not a real date. */
export function labelDay(v: unknown): string {
  const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(String(v ?? '').trim());
  if (!m) return '';
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCDate() !== d || dt.getUTCMonth() !== mo - 1) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Batch number and dates from the text an on-device reader got from the label box, e.g.
 * "| EGBOZKZ6M0475-4\nPRD: 02/11/2026\nEXP: 01/11/2027". Fields that can't be found are ''.
 */
export function parseLabelText(
  text: string,
  beanPrefixes: string[] = [],
  allPrefixes: string[] = beanPrefixes,
  families: string[] = [],
): { batch: string; prod: string; exp: string } {
  const lines = text
    .toUpperCase()
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const dateIn = (l: string) => {
    // "21/1 1/2027": the reader sometimes splits a number with a space
    const m = /(\d{1,2})\s*[/.\-,|]\s*(\d{1,2})\s*[/.\-,|]\s*(\d{4})/.exec(l.replace(/[OD]/g, '0').replace(/(\d) (?=\d)/g, '$1'));
    return m ? labelDay(`${m[1]}/${m[2]}/${m[3]}`) : '';
  };
  let prod = '';
  let exp = '';
  const dates: string[] = [];
  for (const l of lines) {
    const d = dateIn(l);
    if (!d) continue;
    dates.push(d);
    if (/P\W?R\W?D|PR0/.test(l) && !prod) prod = d;
    else if (/E\W?X\W?P|XP/.test(l) && !exp) exp = d;
  }
  // labels print PRD above EXP: use the order when a line's name wasn't read
  if (!prod && dates.length >= 2) prod = dates[0];
  if (!exp && dates.length >= 2) exp = dates[dates.length - 1] === prod ? '' : dates[dates.length - 1];
  let batch = '';
  for (const l of lines) {
    if (/P\W?R\W?D|E\W?X\W?P/.test(l)) continue;
    // "EGB02K26M0475 - 4" -> one word; stray marks the reader adds around it ("| ", "dl ") are separate words
    const joined = l.replace(/\s*[-_~=—–]\s*/g, '-');
    // each word on its own first; then the whole line without spaces (the reader sometimes splits the code: "MU4 75-4")
    for (const word of [...joined.split(/[\s|]+/), joined.replace(/[^A-Z0-9-]/g, '')]) {
      const m = /([A-Z0-9]{7,20})-([A-Z0-9]{1,3})$/.exec(word);
      if (!m) continue;
      let code = m[1];
      // stray letters glued in front: start where the code starts, i.e. at a prefix the stores use or, failing that,
      // where the rest has the roastery layout (3 letters, day, month letter, year, shift, 3-4 digits)
      const starts = [...Array(Math.max(1, code.length - 10)).keys()];
      const clean = (i: number) => cleanScannedBatch(`${code.slice(i)}-0`, beanPrefixes, allPrefixes);
      const at =
        starts.find((i) => allPrefixes.includes(clean(i).slice(0, 3))) ??
        starts.find((i) => /^[A-Z]{3}\d{2}[A-L]\d{2}[ME]\d{3,4}-0$/.test(clean(i)));
      if (at) code = code.slice(at);
      batch = normalizeBatch(cleanScannedBatch(`${code}-${m[2]}`, beanPrefixes, allPrefixes)) ?? '';
      // one character too many ("EGB28J26MI0475-4", "EGBZ8JZ26M0475-4"): drop the one character that leaves a code
      // the stores have entered before whose day matches the printed PRD
      if (!/^[A-Z]{3}\d{2}[A-L]\d{2}[ME]\d{3,4}-\d{1,3}$/.test(batch) && prod && families.length) {
        const fixes = new Set<string>();
        for (let i = 3; i < code.length; i++) {
          const b = normalizeBatch(cleanScannedBatch(`${code.slice(0, i)}${code.slice(i + 1)}-${m[2]}`, beanPrefixes, allPrefixes));
          const f = b && batchFamily(b);
          if (b && f && families.includes(f) && batchCodeDay(b) === prod) fixes.add(b);
        }
        // only when exactly one code fits
        if (fixes.size === 1) batch = [...fixes][0];
      }
      break;
    }
    if (batch) break;
  }
  return { batch, prod, exp };
}

/**
 * Bean prefix and product number of a roastery batch code: "EGB02K26M0475-4" -> "EGB-0475", "BSR09M048-2" -> "BSR-048".
 * Null when the code doesn't have the roastery layout.
 */
export function batchFamily(batch: string): string | null {
  const m = /^([A-Z]{3})\d{2}(?:[A-L]\d{2})?[ME](\d{3,4})-\d{1,3}$/.exec(batch);
  return m ? `${m[1]}-${m[2]}` : null;
}

/**
 * Whether a label read on the tablet can be trusted without a second opinion: every field present, expiry after
 * production, the exact roastery layout with a bean prefix and product number the stores have entered before
 * (`families`, e.g. "EGB-0475"), and the production day inside the code equal to the printed PRD.
 * `newFamilyOk`: also accept a code in the full layout that no store has entered yet (used when two separate reads of
 * the same photo agree exactly).
 */
export function labelReadChecks(r: { batch: string; prod: string; exp: string }, families: string[], newFamilyOk = false): boolean {
  if (!r.batch || !r.prod || !r.exp || r.exp <= r.prod) return false;
  const family = batchFamily(r.batch);
  if (!family) return false;
  if (families.length && !families.includes(family)) {
    // a product number no store has entered yet: only in the full layout, whose day, month and year must match PRD
    if (!newFamilyOk || !batchCodeDay(r.batch)) return false;
  }
  const day = batchCodeDay(r.batch);
  if (day) return day === r.prod;
  // older layout without month and year (BSR09M048-2): the day of month must still match
  return r.batch.slice(3, 5) === r.prod.slice(8, 10);
}

export interface StoreInfo {
  id: number;
  code: string;
  name: string;
  name_ar: string;
  espresso_mode: EspressoMode;
  staff: string[];
  last_doses: Record<string, [number, number]>;
  geofence: boolean;
  beans: Partial<Record<BeanKey, BeanBatch>>;
  tanks: Record<string, Tanks>; // drip slot → tanks in use: a count (1..n) or the exact tank numbers, e.g. [1, 3]
  na: string[]; // items this store does not serve (shown as N/A)
}

/** Drip tanks per item when a store has no setting yet (most stores run two). */
export const DEFAULT_TANKS = 2;
export const MAX_TANKS = 6;
/** A count n means tanks 1..n; a list names the exact tanks in use (numbers stay fixed, like the labels on the tanks). */
export type Tanks = number | number[];
/** The tank numbers in use for a drip item, sorted. */
export function tankList(tanks: Record<string, Tanks> | undefined, slot: string): number[] {
  if (!slot.includes('_drip')) return [1];
  const v = tanks?.[slot];
  if (Array.isArray(v)) {
    const l = [...new Set(v.filter((k) => Number.isInteger(k) && k >= 1 && k <= MAX_TANKS))].sort((a, b) => a - b);
    if (l.length) return l;
  }
  const n = typeof v === 'number' && Number.isInteger(v) && v >= 1 ? Math.min(MAX_TANKS, v) : DEFAULT_TANKS;
  return Array.from({ length: n }, (_, i) => i + 1);
}
/** How many tanks a drip item has. */
export function tanksFor(tanks: Record<string, Tanks> | undefined, slot: string): number {
  return tankList(tanks, slot).length;
}
/** Valid tank setting: a count 1..MAX_TANKS, or a list of distinct tank numbers in 1..MAX_TANKS. */
export function isTanks(v: unknown): v is Tanks {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= MAX_TANKS;
  return Array.isArray(v) && v.length >= 1 && v.length <= MAX_TANKS && new Set(v).size === v.length && v.every((k) => Number.isInteger(k) && k >= 1 && k <= MAX_TANKS);
}
/** Store a list as a plain count when it is just 1..n (keeps old data and exports simple). */
export function packTanks(list: number[]): Tanks {
  const l = [...list].sort((a, b) => a - b);
  return l.every((k, i) => k === i + 1) ? l.length : l;
}

export interface StateResponse {
  now: number;
  store: StoreInfo;
  batches: Batch[]; // today + yesterday (for batches crossing midnight)
  checks: Check[]; // grind & TDS checks for the current and previous shift day
  due?: Bean[]; // beans whose check for the current shift is overdue
  downs: Down[]; // machine off periods: still open, plus today's and yesterday's
  water?: Water[]; // today's water TDS readings (test stores only)
  vapid: string;
}

export function dayKey(ms: number, tzOffsetMin: number): string {
  return new Date(ms + tzOffsetMin * 60000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- grind & TDS check (KRUVE + refractometer)

/** Two shifts a day: morning 04:00–16:00, evening 16:00–04:00 (store time). One check per bean per shift. */
export const SHIFT_START_H = 4;
export type ShiftKey = 'm' | 'e';
export const GRIND_BEANS: Bean[] = ['ethiopian', 'brazilian'];
/** Shifts before this moment are not counted as missed (feature launch: evening shift, 25 Nov 2026, Riyadh). */
export const CHECKS_SINCE_MS = Date.parse('2026-11-25T16:00:00+03:00');
/** A check is overdue this long after its shift starts. */
export const CHECK_GRACE_MS = 60 * 60 * 1000;

/** Which shift a moment belongs to. `day` is the date the shift started on (an evening check at 01:00 belongs to the day before). */
export function shiftOf(ms: number, tzOffsetMin: number): { day: string; sh: ShiftKey; start: number } {
  const local = ms + tzOffsetMin * 60000;
  const shifted = local - SHIFT_START_H * 3600000;
  const day = new Date(shifted).toISOString().slice(0, 10);
  const hourInShiftDay = Math.floor((shifted - Date.parse(day + 'T00:00:00Z')) / 3600000);
  const sh: ShiftKey = hourInShiftDay < 12 ? 'm' : 'e';
  const start = Date.parse(day + 'T00:00:00Z') + (SHIFT_START_H + (sh === 'e' ? 12 : 0)) * 3600000 - tzOffsetMin * 60000;
  return { day, sh, start };
}

/** 20 g sample, weights in tenths of a gram. */
export const GRIND_SAMPLE_T = 200;
export const GRIND_TARGET = {
  top: [100, 110], // > 1000 µm (boulders): 10–11 g, 50–55 %
  mid: [40, 50], // 800–1000 µm (target): 4–5 g, 20–25 %
  base: [40, 50], // < 800 µm (fines): 4–5 g, 20–25 %
} as const;
/** The three chambers must add up to roughly the 20 g sample (allows a little spill). */
export const GRIND_TOTAL_OK: [number, number] = [180, 215];
/** Brewed hot drip TDS, in hundredths of a percent: 1.30 – 1.80 %. */
export const TDS_RANGE: [number, number] = [130, 180];

export type GrindResult = 'ok' | 'weigh' | 'coarse' | 'fine' | 'uneven';
export type TdsResult = 'ok' | 'low' | 'high';

export function diagnoseGrind(top: number, mid: number, base: number): GrindResult {
  const total = top + mid + base;
  if (total < GRIND_TOTAL_OK[0] || total > GRIND_TOTAL_OK[1]) return 'weigh';
  const [tLo, tHi] = GRIND_TARGET.top;
  const [mLo, mHi] = GRIND_TARGET.mid;
  const [bLo, bHi] = GRIND_TARGET.base;
  const coarse = top > tHi || base < bLo;
  const fine = base > bHi || top < tLo;
  if (coarse && fine) return 'uneven'; // big particles *and* fines: burrs, not the setting
  if (coarse) return 'coarse';
  if (fine) return 'fine';
  if (mid < mLo || mid > mHi) return 'uneven';
  return 'ok';
}

export function diagnoseTds(tds: number): TdsResult {
  return tds < TDS_RANGE[0] ? 'low' : tds > TDS_RANGE[1] ? 'high' : 'ok';
}

/** One grind & TDS check attempt. Re-tests are new rows; the latest per shift + bean counts. */
export interface Check {
  id: string;
  sd: string; // shift day
  sh: ShiftKey;
  b: Bean;
  top: number; // tenths of a gram
  mid: number;
  base: number;
  tds: number; // hundredths of a percent
  g: GrindResult;
  r: TdsResult;
  ok: 0 | 1;
  n: string; // who
  at: number;
}

export function isValidCheckInput(v: { top?: unknown; mid?: unknown; base?: unknown; tds?: unknown }): boolean {
  const g = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 300;
  return g(v.top) && g(v.mid) && g(v.base) && Number.isInteger(v.tds) && (v.tds as number) >= 0 && (v.tds as number) <= 2500;
}

/** "10.5" from tenths of a gram. */
export const fmtTenths = (n: number) => (n / 10).toFixed(1).replace(/\.0$/, '');
/** "1.45" from hundredths of a percent. */
export const fmtTds = (n: number) => (n / 100).toFixed(2);

// ---------------------------------------------------------------- machine off (cleaning / maintenance)

/** One off → on period of one item's machine. */
export interface Down {
  id: string;
  s: string; // slot
  off: number;
  on?: number; // missing while still off
  n: string; // who turned it off
  n2?: string; // who turned it back on
}

/** The open off period for a slot, if the machine is off now. */
export const openDown = (downs: Down[] | undefined, slot: string) => downs?.find((d) => d.s === slot && d.on == null);

/** True when the moment `t` falls inside an off period of `slot` (expiries then are silent). */
export const wasOff = (downs: Down[] | undefined, slot: string, t: number) =>
  !!downs?.some((d) => d.s === slot && d.off <= t && (d.on == null || d.on >= t));

// ---------------------------------------------------------------- shots thrown during service

/** Suggest recalibrating when this many shots are thrown within the window. */
export const SERVICE_PROMPT = { shots: 3, windowMs: 30 * 60 * 1000 };
export const MAX_SERVICE_SHOTS = 10; // per tap
/** Coffee thrown during service, tenths of a gram. */
export const serviceTenths = (b: { s1?: number; s2?: number }) => thrownTenths(b.s1 ?? 0, b.s2 ?? 0);
/** Shots thrown during service in the last window (recalibrate prompt). */
export const recentShots = (b: { st?: number[] } | undefined, now: number) => (b?.st ?? []).filter((t) => now - t <= SERVICE_PROMPT.windowMs && t <= now).length;

// ---------------------------------------------------------------- not served (N/A) and bag dates

export const isNA = (na: string[] | undefined, slot: string) => !!na?.includes(slot);
/** Slots that use a bean (espresso bag covers every espresso slot). */
export const slotsOfBean = (bean: BeanKey, mode: EspressoMode) =>
  bean === 'espresso' ? (mode === 'single' ? ['espresso'] : ['espresso_hot', 'espresso_cold']) : [`hot_drip:${bean}`, `iced_drip:${bean}`];
/** A bean is not used at all when every item that uses it is N/A. */
export const beanUnused = (na: string[] | undefined, bean: BeanKey, mode: EspressoMode) => slotsOfBean(bean, mode).every((sl) => isNA(na, sl));

export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z'));
/** A bag is expired from the day after its expiry date (store time). */
export const bagExpired = (b: BeanBatch | undefined, today: string) => !!b?.exp && b.exp < today;
