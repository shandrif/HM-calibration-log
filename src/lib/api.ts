import type { ReportLine } from '../../shared/wasteReport';
import type { BeanKey, Batch, Check, Down, ShiftKey, StateResponse, StoreInfo, Tanks, Water } from '../../shared/config';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public data: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, String(data.error ?? 'failed'), data);
  if (method !== 'GET') announceChange();
  return data as T;
}

// Other tabs of the app on this device (a second window, the installed app next to the browser)
// hear about every change at once, so a tab in the background never keeps announcing an item that was handled here.
let syncChannel: BroadcastChannel | null = null;
function channel(): BroadcastChannel | null {
  try {
    if (!syncChannel && typeof BroadcastChannel !== 'undefined') syncChannel = new BroadcastChannel('hm-sync');
  } catch {
    /* not supported */
  }
  return syncChannel;
}
function announceChange() {
  try {
    channel()?.postMessage('changed');
  } catch {
    /* ignore */
  }
}
/** Run fn whenever another tab of the app on this device changed something. */
export function onOtherTabChange(fn: () => void): () => void {
  const c = channel();
  if (!c) return () => {};
  const h = () => fn();
  c.addEventListener('message', h);
  return () => c.removeEventListener('message', h);
}

/** Batch number → production / expiry date (YYYY-MM-DD). */
export type Lots = Record<string, { prod: string; exp: string }>;
export type LogResponse = { day: string; store: StoreInfo; batches: Batch[]; checks?: Check[]; downs?: Down[] };

export interface ChecksRow {
  sid: number;
  bean: 'ethiopian' | 'brazilian';
  done: number;
  passed: number;
  failing: number;
  failed_first: number;
  coarse: number;
  fine: number;
  uneven: number;
  low: number;
  high: number;
  retested: number;
}
export interface ChecksResponse {
  from: string;
  to: string;
  today: string;
  expected: number;
  rows: ChecksRow[];
}

export type Fix = { lat: number; lng: number; acc: number } | undefined;

export const api = {
  login: (code: string, pin: string, fix: Fix) => req<{ ok: true }>('POST', '/api/login', { code, pin, fix }),
  logout: () => req('POST', '/api/logout'),
  state: () => req<StateResponse>('GET', '/api/state'),
  start: (body: { slot: string; staff: string; d1?: number; d2?: number; w1?: number; w2?: number; k?: number; fix: Fix }) =>
    req<{ now: number; day: string; batch: Batch }>('POST', '/api/batches', body),
  void: (id: string, day: string) => req('POST', `/api/batches/${id}/void`, { day }),
  discard: (id: string, day: string, ml: number) => req('POST', `/api/batches/${id}/discard`, { day, ml }),
  staff: (names: string[]) => req<{ staff: string[] }>('PUT', '/api/staff', { names }),
  /** Batch code prefix -> bean, for the on-device label reader. */
  scanPrefixes: () => req<{ owners: Record<string, BeanKey>; families: string[] }>('GET', '/api/beans/prefixes'),
  /** How an on-device label read went (logged on the server only). */
  scanLog: (b: { how: string; bean: string; ms: number; text: string; batch?: string; prod?: string; exp?: string }) => req<{ ok: true }>('POST', '/api/beans/scan-log', b),
  /** Read batch number and dates from a photo of a bag label (data URL); staff check the result. */
  scanBag: (image: string, bean: string) => req<{ batch: string; prod: string; exp: string; looksLike?: BeanKey }>('POST', '/api/beans/scan', { image, bean }),
  setBean: (bean: string, batch: string, by: string, prod: string, exp: string) => req<{ beans: StoreInfo['beans'] }>('PUT', '/api/beans', { bean, batch, by, prod, exp }),
  setTanks: (tanks: Record<string, Tanks>, pin: string, force = false) => req<{ tanks: Record<string, Tanks> }>('PUT', '/api/tanks', { tanks, pin, force }),
  emptyTank: (id: string, day: string) => req<{ ok: true; e: number; already?: boolean }>('POST', `/api/batches/${id}/empty`, { day }),
  setNA: (slot: string, na: boolean) => req<{ na: string[] }>('PUT', '/api/na', { slot, na }),
  log: (day: string) => req<LogResponse>('GET', `/api/log?day=${day}`),
  saveCheck: (body: { sh: ShiftKey; bean: string; top: number; mid: number; base: number; tds: number; staff: string; fix: Fix }) =>
    req<{ now: number; check: Check }>('POST', '/api/checks', body),
  saveWater: (ppm: number, staff: string) => req<{ now: number; water: Water }>('POST', '/api/water', { ppm, staff }),
  shots: (id: string, day: string, d1: number, d2: number) => req<{ now: number; batch: Batch }>('POST', `/api/batches/${id}/shots`, { day, d1, d2 }),
  machineOff: (slot: string, staff: string, fix: Fix) => req<{ now: number; down: Down }>('POST', '/api/downtime', { slot, staff, fix }),
  machineOn: (id: string, staff: string, fix: Fix) => req<{ now: number; down: Down }>('POST', `/api/downtime/${id}/on`, { staff, fix }),
  logDays: () => req<{ days: Record<string, number> }>('GET', '/api/log/days'),
  lots: (bns: string[]) => req<{ lots: Lots }>('GET', `/api/lots?bn=${encodeURIComponent(bns.join(','))}`),
  subscribe: (sub: PushSubscriptionJSON) => req('POST', '/api/push/subscribe', sub),
  unsubscribe: (endpoint: string) => req('POST', '/api/push/unsubscribe', { endpoint }),
  testPush: () => req('POST', '/api/push/test'),
};

export const adminApi = {
  login: (password: string) => req('POST', '/api/admin/login', { password }),
  logout: () => req('POST', '/api/admin/logout'),
  overview: () => req<AdminOverview>('GET', '/api/admin/overview'),
  createStore: (s: StoreBody & { pin: string }) => req<{ id: number }>('POST', '/api/admin/stores', s),
  updateStore: (id: number, s: StoreBody & { pin?: string }) => req('PUT', `/api/admin/stores/${id}`, s),
  log: (store: number, day: string) => req<LogResponse>('GET', `/api/admin/log?store=${store}&day=${day}`),
  water: (from: string, to: string) =>
    req<{ from: string; to: string; today: string; rows: { sid: number; day: string; ppm: number; by: string; at: number }[] }>('GET', `/api/admin/water?from=${from}&to=${to}`),
  checks: (from: string, to: string) => req<ChecksResponse>('GET', `/api/admin/checks?from=${from}&to=${to}`),
  logDays: (store: number) => req<{ days: Record<string, number> }>('GET', `/api/admin/log/days?store=${store}`),
  lots: (store: number, bns: string[]) => req<{ lots: Lots }>('GET', `/api/admin/lots?store=${store}&bn=${encodeURIComponent(bns.join(','))}`),
  refreshUsage: () => req('POST', '/api/admin/usage/refresh'),
  waste: (from: string, to: string) => req<WasteResponse>('GET', `/api/admin/waste?from=${from}&to=${to}`),
  wasteDaily: (from: string, to: string) => req<Required<WasteResponse>>('GET', `/api/admin/waste?from=${from}&to=${to}&daily=1`),
  saveWasteReport: (lines: ReportLine[]) =>
    req<{ days: string[] }>('POST', '/api/admin/wastage-report', { rows: lines.map((l) => ({ date: l.day, store: l.store, bean: l.bean, kg: l.grams / 1000, sar: l.sar, code: l.code })) }),
  wasteReports: () => req<{ days: { day: string; at: number; lines: ReportLine[] }[] }>('GET', '/api/admin/wastage-report'),
  batches: (from: string, to: string) => req<BatchesResponse>('GET', `/api/admin/batches?from=${from}&to=${to}`),
  pins: (body: { ids?: number[]; onlyMissing?: boolean }) =>
    req<{ pins: { id: number; code: string; name: string; pin: string }[] }>('POST', '/api/admin/pins', body),
};

export interface BatchesResponse {
  from: string;
  to: string;
  rows: {
    sid: number;
    bn: string;
    slot: string;
    v: number[]; // logs, discardMl, discards, w1, w2, wgTenths, sumD1, sumD2, service s1, service s2
    mn1: number | null;
    mx1: number | null;
    mn2: number | null;
    mx2: number | null;
    first: string;
    last: string;
  }[];
  bags?: { bean: string; batch: string; prod: string; exp: string }[];
}

export interface WasteResponse {
  from: string;
  to: string;
  today: string;
  totals: Record<string, Record<string, number[]>>; // storeId -> slot -> [ml, discards, batches, dose1 thrown, dose2 thrown, thrown 0.1 g, service dose1, service dose2]
  days?: Record<string, WasteResponse['totals']>; // the same per day (daily=1)
}

type StoreBody = Omit<Partial<AdminStore>, 'tanks'> & { tanks?: Record<string, Tanks> };

export interface AdminStore {
  id: number;
  code: string;
  name: string;
  name_ar: string;
  lat: number | null;
  lng: number | null;
  radius_m: number;
  espresso_mode: 'pair' | 'single';
  active: number | boolean;
  syrve_code: string;
  city: string;
  region: string;
  zone: string;
  sub_zone: string;
  area_manager: string;
  rom: string;
  location_type: string;
  drive_thru: string;
  coord_evidence: string;
  opening_date: string;
  source: 'manual' | 'master';
  synced_at: number;
  has_pin: number;
  tanks: string;
  na: string;
  login_at: number;
  login_loc: '' | 'in' | 'out' | 'none' | 'nostore';
  login_dist: number | null;
}
export interface AdminOverview {
  now: number;
  today: string;
  stores: AdminStore[];
  stats: { id: number; logs: number; voided: number; discarded_ml: number; discarded_iced_ml?: number; last_at: number | null; located?: number; away?: number; unlocated?: number }[];
  usage: null | {
    at: number;
    day: string;
    period?: 'day' | 'month';
    requests: number;
    rowsRead: number;
    rowsWritten: number;
    storageBytes: number;
    byScript: Record<string, number>;
    error?: string;
  };
  limits: { plan: 'free' | 'paid'; period: 'day' | 'month'; requests: number; rowsRead: number; rowsWritten: number; storageBytes: number };
  warnAt: number;
  analyticsConfigured: boolean;
}
