import { LABEL_MODEL, labelRequest, readBagLabel } from './label';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  type Batch,
  type StoreInfo,
  type StateResponse,
  type EspressoMode,
  slotDef,
  espressoLifeH,
  canWaterTds,
  TRAINING_STORES,
  isValidPpm,
  waterResult,
  type Water,
  isValidDose,
  isValidDiscard,
  isValidThrown,
  thrownTenths,
  beanOf,
  normalizeBatch,
  batchFamily,
  canScanBag,
  tankList,
  isTanks,
  packTanks,
  BEAN_KEYS,
  type BeanKey,
  type BeanBatch,
  dayKey,
  GEOFENCE_DEFAULT_M,
  type Check,
  type Bean,
  type ShiftKey,
  shiftOf,
  diagnoseGrind,
  diagnoseTds,
  isValidCheckInput,
  GRIND_BEANS,
  CHECK_GRACE_MS,
  CHECKS_SINCE_MS,
  type Down,
  MAX_SERVICE_SHOTS,
  isNA,
  beanUnused,
  isDay,
  bagExpired,
} from '../shared/config';
import { signToken, verifyToken, hashPin, randomId, safeEqual, sha256hex } from './lib/crypto';
import { checkGeofence, type Fix } from './lib/geo';
import { sendTickle } from './lib/push';
import { fetchUsage, planLimits, WARN_AT, type UsageSnapshot } from './lib/usage';

export interface Env {
  DB: D1Database;
  /** Workers AI: reads the batch number and dates from a photo of a bean bag label. */
  AI?: Ai;
  TZ_OFFSET_MIN: string;
  RETENTION_DAYS: string;
  VAPID_PUBLIC_KEY: string;
  PUBLIC_ORIGIN?: string;
  ACCOUNT_ID?: string;
  SESSION_SECRET: string;
  ADMIN_PASSWORD: string;
  VAPID_PRIVATE_JWK?: string;
  ANALYTICS_TOKEN?: string;
  /** Cloudflare plan for the usage card: "paid" (Workers Paid, monthly allowance) or "free" (daily limits). */
  PLAN?: string;
  /** Testing only: comma-separated store codes whose hot drip expires 4 min after brewing. */
  FAST_HOT_DRIP_STORES?: string;
  /** Secret mixed into PIN hashes made after it is set (see pinPepper). Lets SESSION_SECRET be changed safely. */
  PIN_PEPPER?: string;
}

type StoreRow = {
  id: number;
  code: string;
  name: string;
  name_ar: string;
  pin_hash: string;
  pin_salt: string;
  pin_ver: number;
  lat: number | null;
  lng: number | null;
  radius_m: number;
  espresso_mode: EspressoMode;
  staff: string;
  last_doses: string;
  beans: string;
  tanks: string;
  na: string;
  active: number;
  fail_count: number;
  locked_until: number;
};

type Session = { sid: number; pv: number; iat: number };
type AppCtx = Context<{ Bindings: Env; Variables: { store: StoreRow } }>;

const STORE_COOKIE = 'hm_s';
const ADMIN_COOKIE = 'hm_a';
const COOKIE_MAX_AGE = 180 * 24 * 3600;

const app = new Hono<{ Bindings: Env; Variables: { store: StoreRow } }>();

const tz = (env: Env) => Number(env.TZ_OFFSET_MIN || 180);
const err = (c: Context, status: number, code: string, extra: object = {}) =>
  c.json({ error: code, ...extra }, status as 400);

/**
 * Cross-site request guard for every API call that changes something.
 * Session cookies are SameSite=Lax, which browsers still send on requests from sibling sites
 * (any *.hmreport.com page counts as the same site), and readBody() accepts any body type. Without
 * this, a page on another hmreport.com subdomain could post to e.g. /api/admin/pins and reset every
 * store PIN while an admin is signed in. So: a browser request must come from this app's own origin,
 * and a request with a body must be JSON (which other origins cannot send without a CORS preflight).
 */
app.use('/api/*', async (c, next) => {
  const m = c.req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  const allowed = new Set([new URL(c.req.url).origin]);
  if (c.env.PUBLIC_ORIGIN) allowed.add(c.env.PUBLIC_ORIGIN.replace(/\/+$/, ''));
  const origin = c.req.header('origin');
  if (origin) {
    if (!allowed.has(origin)) return err(c, 403, 'bad_origin');
  } else {
    const site = c.req.header('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'none') return err(c, 403, 'bad_origin');
  }
  const len = Number(c.req.header('content-length') ?? 0);
  // The largest real request is a bag-label photo (under 1.5 MB). Anything bigger only costs CPU to parse.
  if (len > MAX_BODY_BYTES) return err(c, 413, 'too_large');
  const type = (c.req.header('content-type') ?? '').toLowerCase();
  if ((len > 0 || c.req.header('transfer-encoding')) && !type.startsWith('application/json')) return err(c, 415, 'json_only');
  return next();
});

/** API answers may not be shown inside another site's frame (stops click-jacking of the admin page). */
app.use('/api/*', async (c, next) => {
  await next();
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'same-origin');
});

/** Only real browser push services (Chrome/Android, Firefox, Safari/iPhone, Edge/Windows) may be subscribed. */
function isPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.port) return false;
  const h = u.hostname;
  return (
    ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(h) ||
    h.endsWith('.push.apple.com') ||
    h.endsWith('.notify.windows.com')
  );
}

// ---------------------------------------------------------------- sign-in guard
//
// Wrong PINs and admin passwords are counted in the login_guard table (migration 0009) in ONE database
// step before the PIN is checked, so guesses sent in parallel all count (the old read-then-write counter
// let about 24 of 60 parallel guesses through). Counting per store AND per visitor IP means one person
// typing wrong PINs no longer locks the store for everyone, while a store-wide limit still stops
// guessing spread over many IPs. Until the migration is applied the old per-store counter is used.

const GUARD_WINDOW_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 2_000_000;
const SCANS_PER_DAY = 60;
const PUSH_SUBS_PER_STORE = 20;

const clientIp = (c: Context) => c.req.header('cf-connecting-ip') || 'unknown';

/**
 * Counts one attempt for `key` (max `max` per 15 minutes). Returns the time the key is locked until
 * (0 = not locked), or null when the login_guard table does not exist yet.
 */
async function takeAttempt(env: Env, key: string, max: number, now: number): Promise<number | null> {
  try {
    const r = await env.DB.prepare(
      `INSERT INTO login_guard (key, fails, locked_until, updated_at) VALUES (?1, 1, 0, ?2)
       ON CONFLICT (key) DO UPDATE SET
         fails = CASE WHEN locked_until > ?2 THEN fails WHEN updated_at < ?2 - ?3 THEN 1 ELSE fails + 1 END,
         locked_until = CASE WHEN locked_until > ?2 THEN locked_until
                             WHEN updated_at >= ?2 - ?3 AND fails + 1 > ?4 THEN ?2 + ?3 ELSE 0 END,
         updated_at = ?2
       RETURNING locked_until`,
    )
      .bind(key, now, GUARD_WINDOW_MS, max)
      .first<{ locked_until: number }>();
    return r && r.locked_until > now ? r.locked_until : 0;
  } catch (e) {
    if (/no such table/i.test(String(e))) return null;
    throw e;
  }
}

async function clearAttempts(env: Env, keys: string[]) {
  try {
    await env.DB.prepare(`DELETE FROM login_guard WHERE key IN (${keys.map((_, i) => `?${i + 1}`).join(',')})`).bind(...keys).run();
  } catch {
    /* table not there yet */
  }
}

// PINs made after PIN_PEPPER is set are hashed with it (their salt starts with "p2."), so SESSION_SECRET
// can later be changed (to sign everyone out) without breaking those PINs. Older PINs keep SESSION_SECRET.
const PEPPER_MARK = 'p2.';
const newPinSalt = (env: Env) => (env.PIN_PEPPER ? PEPPER_MARK : '') + randomId(12);
const pinPepper = (env: Env, salt: string) => (salt.startsWith(PEPPER_MARK) && env.PIN_PEPPER ? env.PIN_PEPPER : env.SESSION_SECRET);
const pinHashFor = (env: Env, pin: string, salt: string) => hashPin(pin, salt, pinPepper(env, salt));

/**
 * Checks a store PIN with the sign-in guard. Returns null when the PIN is right, otherwise the error
 * response to send (`badCode` for a wrong PIN, 429 `locked` while locked).
 */
async function checkStorePin(c: AppCtx, store: StoreRow, pin: string, badCode: string): Promise<Response | null> {
  const now = Date.now();
  const keys = [`pin:${store.id}:${clientIp(c)}`, `pin:${store.id}`];
  const mine = await takeAttempt(c.env, keys[0], 5, now);
  if (mine === null) return legacyStorePin(c, store, pin, badCode);
  if (mine) return err(c, 429, 'locked', { until: mine });
  const all = await takeAttempt(c.env, keys[1], 20, now);
  if (all) return err(c, 429, 'locked', { until: all });
  const ok = !!store.pin_hash && safeEqual(await pinHashFor(c.env, pin, store.pin_salt), store.pin_hash);
  if (!ok) return err(c, 401, badCode);
  await clearAttempts(c.env, keys);
  return null;
}

/** The old per-store counter, used only until migration 0009 is applied. */
async function legacyStorePin(c: AppCtx, store: StoreRow, pin: string, badCode: string): Promise<Response | null> {
  const now = Date.now();
  if (store.locked_until > now) return err(c, 429, 'locked', { until: store.locked_until });
  const ok = !!store.pin_hash && safeEqual(await pinHashFor(c.env, pin, store.pin_salt), store.pin_hash);
  if (ok) return null;
  const fails = store.fail_count + 1;
  const lock = fails >= 5 ? now + GUARD_WINDOW_MS : 0;
  await c.env.DB.prepare('UPDATE stores SET fail_count = ?1, locked_until = ?2 WHERE id = ?3').bind(lock ? 0 : fails, lock, store.id).run();
  return err(c, 401, badCode);
}

function storeInfo(s: StoreRow): StoreInfo {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    name_ar: s.name_ar,
    espresso_mode: s.espresso_mode,
    staff: safeJson<string[]>(s.staff, []),
    last_doses: safeJson(s.last_doses, {}),
    geofence: s.lat != null && s.lng != null,
    beans: safeJson(s.beans, {}),
    tanks: safeJson(s.tanks, {}),
    na: safeJson<string[]>(s.na, []),
  };
}

function safeJson<T>(s: string | null | undefined, fallback: T): T {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}

function cookieOpts(c: Context) {
  // Secure only when the visitor really used https (Cloudflare may hand the Worker an https URL for an http visit,
  // and Safari drops a Secure cookie set on an http page, which looks like "sign-in does nothing").
  const visitor = c.req.header('cf-visitor');
  const scheme = visitor ? (safeJson<{ scheme?: string }>(visitor, {}).scheme ?? '') : new URL(c.req.url).protocol.replace(':', '');
  const secure = scheme === 'https';
  return { httpOnly: true, secure, sameSite: 'Lax' as const, path: '/', maxAge: COOKIE_MAX_AGE };
}

async function readBody<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    return {} as T;
  }
}

function parseFix(f: unknown): Fix | undefined {
  if (!f || typeof f !== 'object') return undefined;
  const o = f as Record<string, unknown>;
  return { lat: Number(o.lat), lng: Number(o.lng), acc: Number(o.acc) };
}

/**
 * Batches for the board: all of today, plus only those of yesterday that still matter (expired less than 7 hours
 * ago — older ones show as "not started"). The database filters, so far less JSON passes through the Worker.
 */
async function boardBatches(env: Env, storeId: number, today: string, yesterday: string, now: number): Promise<Batch[]> {
  const { results } = await env.DB.prepare(
    `SELECT batches AS b FROM days WHERE store_id = ?1 AND day = ?2
     UNION ALL
     SELECT json_group_array(json(j.value)) FROM days d, json_each(d.batches) j
       WHERE d.store_id = ?1 AND d.day = ?3 AND json_extract(j.value, '$.x') > ?4`,
  )
    .bind(storeId, today, yesterday, now - 7 * 3600 * 1000)
    .all<{ b: string | null }>();
  return results.flatMap((r) => safeJson<Batch[]>(r.b, [])).sort((a, b) => a.t - b.t);
}

async function batchesFor(env: Env, storeId: number, days: string[]): Promise<Batch[]> {
  const q = `SELECT batches FROM days WHERE store_id = ?1 AND day IN (${days.map((_, i) => `?${i + 2}`).join(',')})`;
  const { results } = await env.DB.prepare(q)
    .bind(storeId, ...days)
    .all<{ batches: string }>();
  return results.flatMap((r) => safeJson<Batch[]>(r.batches, [])).sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- grind & TDS checks

type CheckRow = { id: string; sd: string; sh: string; bean: string; top: number; mid: number; base: number; tds: number; g: string; r: string; ok: number; by: string; at: number };
const toCheck = (r: CheckRow): Check => ({
  id: r.id, sd: r.sd, sh: r.sh as ShiftKey, b: r.bean as Bean, top: r.top, mid: r.mid, base: r.base, tds: r.tds,
  g: r.g as Check['g'], r: r.r as Check['r'], ok: r.ok ? 1 : 0, n: r.by, at: r.at,
});

async function checksFor(env: Env, storeId: number, days: string[]): Promise<Check[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM checks WHERE store_id = ?1 AND sd IN (${days.map((_, i) => `?${i + 2}`).join(',')}) ORDER BY at`,
  )
    .bind(storeId, ...days)
    .all<CheckRow>();
  return results.map(toCheck);
}

function prevDayKey(day: string) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Beans whose check for the current shift is overdue (shift started more than an hour ago, no attempt yet). */
/** Beans the store must grind-check: every drip bean it serves (a bean whose items are all N/A is skipped). */
function checkBeans(store: { na: string; espresso_mode: EspressoMode }): Bean[] {
  const na = safeJson<string[]>(store.na, []);
  return GRIND_BEANS.filter((b) => !beanUnused(na, b, store.espresso_mode));
}

function overdueBeans(checks: Check[], now: number, tzMin: number, beans: Bean[] = GRIND_BEANS): Bean[] {
  const cur = shiftOf(now, tzMin);
  if (now - cur.start < CHECK_GRACE_MS || cur.start < CHECKS_SINCE_MS) return [];
  return beans.filter((b) => !checks.some((c) => c.sd === cur.day && c.sh === cur.sh && c.b === b));
}

// ---------------------------------------------------------------- machine off periods

type DownRow = { id: string; slot: string; off_at: number; on_at: number | null; by_off: string; by_on: string };
const toDown = (r: DownRow): Down => ({ id: r.id, s: r.slot, off: r.off_at, ...(r.on_at != null ? { on: r.on_at, n2: r.by_on } : {}), n: r.by_off });

/** Off periods that are still open, plus everything from the given days. */
async function downsFor(env: Env, storeId: number, days: string[]): Promise<Down[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, slot, off_at, on_at, by_off, by_on FROM downtime
     WHERE store_id = ?1 AND (on_at IS NULL OR day IN (${days.map((_, i) => `?${i + 2}`).join(',')})) ORDER BY off_at`,
  )
    .bind(storeId, ...days)
    .all<DownRow>();
  return results.map(toDown);
}

function todayAndYesterday(env: Env, now: number) {
  return [dayKey(now, tz(env)), dayKey(now - 24 * 3600 * 1000, tz(env))];
}

// ---------------------------------------------------------------- store session

async function requireStore(c: AppCtx, next: () => Promise<void>) {
  const s = await verifyToken<Session>(getCookie(c, STORE_COOKIE), c.env.SESSION_SECRET);
  // a sign-in is good for as long as its cookie (180 days), also when someone kept a copy of the cookie
  if (!s || !(Date.now() - s.iat <= COOKIE_MAX_AGE * 1000)) return err(c, 401, 'signed_out');
  const store = await c.env.DB.prepare('SELECT * FROM stores WHERE id = ?1').bind(s.sid).first<StoreRow>();
  if (!store || !store.active || store.pin_ver !== s.pv) {
    deleteCookie(c, STORE_COOKIE, { path: '/' });
    return err(c, 401, 'signed_out');
  }
  c.set('store', store);
  await next();
}

app.post('/api/login', async (c) => {
  const body = await readBody<{ code?: string; pin?: string; fix?: unknown }>(c);
  const code = String(body.code ?? '').trim().toUpperCase();
  const pin = String(body.pin ?? '').trim();
  if (!code || !pin) return err(c, 400, 'missing');
  const store = await c.env.DB.prepare('SELECT * FROM stores WHERE code = ?1').bind(code).first<StoreRow>();
  const now = Date.now();
  if (!store || !store.active) return err(c, 401, 'bad_login');
  if (!store.pin_hash) return err(c, 401, 'no_pin');
  const denied = await checkStorePin(c, store, pin, 'bad_login');
  if (denied) return denied;
  const geo = checkGeofence(store, parseFix(body.fix));
  // location is never required: just remember what this sign-in shared (one row update)
  const loc = store.lat == null ? 'nostore' : geo.distance == null ? 'none' : geo.ok ? 'in' : 'out';
  await c.env.DB.prepare('UPDATE stores SET fail_count = 0, login_at = ?1, login_loc = ?2, login_dist = ?3 WHERE id = ?4')
    .bind(now, loc, geo.distance ?? null, store.id)
    .run();
  const token = await signToken({ sid: store.id, pv: store.pin_ver, iat: now } satisfies Session, c.env.SESSION_SECRET);
  setCookie(c, STORE_COOKIE, token, cookieOpts(c));
  return c.json({ ok: true });
});

app.post('/api/logout', (c) => {
  deleteCookie(c, STORE_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

app.get('/api/state', requireStore, async (c) => {
  const store = c.get('store');
  const now = Date.now();
  const sd = shiftOf(now, tz(c.env)).day;
  const days = todayAndYesterday(c.env, now);
  const [batches, checks, downs, water] = await Promise.all([
    boardBatches(c.env, store.id, days[0], days[1], now),
    checksFor(c.env, store.id, [sd, prevDayKey(sd)]),
    downsFor(c.env, store.id, days),
    canWaterTds(store.code) ? waterFor(c.env, store.id, sd) : Promise.resolve(undefined),
  ]);
  return c.json({
    now,
    store: storeInfo(store),
    batches,
    checks,
    downs,
    ...(water ? { water } : {}),
    due: overdueBeans(checks, now, tz(c.env), checkBeans(store)),
    vapid: c.env.VAPID_PUBLIC_KEY || '',
  } satisfies StateResponse);
});

/** Start a batch: one row written. */
app.post('/api/batches', requireStore, async (c) => {
  const store = c.get('store');
  const body = await readBody<{ slot?: string; staff?: string; d1?: number; d2?: number; w1?: number; w2?: number; k?: number; fix?: unknown }>(c);
  const def = slotDef(String(body.slot));
  if (!def) return err(c, 400, 'bad_slot');
  const espressoSlots = store.espresso_mode === 'single' ? ['espresso'] : ['espresso_hot', 'espresso_cold'];
  if (def.kind === 'espresso' && !espressoSlots.includes(def.slot)) return err(c, 400, 'bad_slot');
  const staff = String(body.staff ?? '').trim().slice(0, 40);
  if (!staff) return err(c, 400, 'no_staff');
  if (def.kind === 'espresso' && (!isValidDose(body.d1) || !isValidDose(body.d2))) return err(c, 400, 'bad_dose');
  let tank = 1;
  if (def.kind === 'drip') {
    const tanks = tankList(safeJson(store.tanks, {}), def.slot);
    // with a single tank there is nothing to choose: use it, whatever number the app sent (older apps sent 1)
    tank = tanks.length === 1 ? tanks[0] : (body.k ?? 1);
    // the tank was removed on another device: send the current tanks so the app can update and ask again
    if (!Number.isInteger(tank) || !tanks.includes(tank)) return err(c, 409, 'bad_tank', { tanks: safeJson(store.tanks, {}) });
  }
  if ((body.w1 !== undefined && !isValidThrown(body.w1)) || (body.w2 !== undefined && !isValidThrown(body.w2))) return err(c, 400, 'bad_thrown');
  if (isNA(safeJson<string[]>(store.na, []), def.slot)) return err(c, 409, 'not_available');
  // a bag past its expiry date cannot be used: a new batch has to be entered first
  const bag = safeJson<Partial<Record<BeanKey, BeanBatch>>>(store.beans, {})[beanOf(def.slot)];
  if (bagExpired(bag, dayKey(Date.now(), tz(c.env)))) return err(c, 409, 'bag_expired', { exp: bag!.exp });
  const geo = checkGeofence(store, parseFix(body.fix));

  const now = Date.now();
  const ready = now + def.brewMs;
  const fast = def.station === 'hot_drip' && (c.env.FAST_HOT_DRIP_STORES ?? '').split(',').map((x) => x.trim().toUpperCase()).includes(store.code.toUpperCase());
  const batch: Batch = { id: randomId(), s: def.slot, t: now, r: ready, x: ready + (fast ? 4 * 60 * 1000 : def.kind === 'espresso' ? espressoLifeH(store.code) * 3600 * 1000 : def.lifeMs), n: staff };
  if (def.kind === 'espresso') {
    batch.d1 = body.d1;
    batch.d2 = body.d2;
    if (body.w1) batch.w1 = body.w1;
    if (body.w2) batch.w2 = body.w2;
    if (body.w1 || body.w2) batch.wg = thrownTenths(body.w1, body.w2);
  }
  if (geo.distance != null) batch.m = geo.distance;
  else if (store.lat != null) batch.nl = 1; // store has a location but the device did not share one
  const bn = safeJson<Partial<Record<BeanKey, BeanBatch>>>(store.beans, {})[beanOf(def.slot)]?.cur;
  if (bn) batch.bn = bn;
  if (tank > 1) batch.k = tank;
  const day = dayKey(now, tz(c.env));
  const json = JSON.stringify(batch);
  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO days (day, store_id, batches) VALUES (?1, ?2, json_array(json(?3)))
       ON CONFLICT (day, store_id) DO UPDATE SET batches = json_insert(days.batches, '$[#]', json(?3))`,
    ).bind(day, store.id, json),
  ];
  if (def.kind === 'espresso') {
    stmts.push(
      c.env.DB.prepare(`UPDATE stores SET last_doses = json_set(last_doses, '$.' || ?1, json(?2)) WHERE id = ?3`).bind(
        def.slot,
        JSON.stringify([body.d1, body.d2]),
        store.id,
      ),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ now, day, batch });
});

/** Update one field of a batch inside the day row, atomically in SQL. */
async function patchBatch(env: Env, storeId: number, day: string, id: string, field: 'v' | 'dl' | 'e', value: number, guard: string) {
  const res = await env.DB.prepare(
    `UPDATE days SET batches = json_set(batches,
        '$[' || (SELECT j.key FROM json_each(days.batches) j WHERE json_extract(j.value, '$.id') = ?3) || '].${field}', ?4)
     WHERE day = ?1 AND store_id = ?2
       AND EXISTS (SELECT 1 FROM json_each(days.batches) j WHERE json_extract(j.value, '$.id') = ?3 AND ${guard})`,
  )
    .bind(...[day, storeId, id, value, Date.now()].slice(0, guard.includes('?5') ? 5 : 4))
    .run();
  return res.meta.changes > 0;
}

app.post('/api/batches/:id/void', requireStore, async (c) => {
  const store = c.get('store');
  const { day } = await readBody<{ day?: string }>(c);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return err(c, 400, 'bad_day');
  // Only a batch that has not expired yet can be reset.
  const ok = await patchBatch(c.env, store.id, day, c.req.param('id') ?? '', 'v', Date.now(), `json_extract(j.value, '$.v') IS NULL AND json_extract(j.value, '$.x') > ?5`);
  return ok ? c.json({ ok: true }) : err(c, 409, 'cannot_reset');
});

app.post('/api/batches/:id/discard', requireStore, async (c) => {
  const store = c.get('store');
  const { day, ml } = await readBody<{ day?: string; ml?: number }>(c);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return err(c, 400, 'bad_day');
  if (!isValidDiscard(ml)) return err(c, 400, 'bad_amount');
  // Allowed for 30 minutes after the batch started, or 15 minutes after its tank was emptied.
  const ok = await patchBatch(c.env, store.id, day, c.req.param('id') ?? '', 'dl', ml,
    `(json_extract(j.value, '$.t') > ?5 - 1800000 OR json_extract(j.value, '$.e') > ?5 - 900000)`);
  return ok ? c.json({ ok: true }) : err(c, 409, 'too_late');
});

/** Bad shots thrown during service, logged against the running espresso calibration (one row written). */
app.post('/api/batches/:id/shots', requireStore, async (c) => {
  const store = c.get('store');
  const { day, d1 = 0, d2 = 0 } = await readBody<{ day?: string; d1?: number; d2?: number }>(c);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return err(c, 400, 'bad_day');
  const ok = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_SERVICE_SHOTS;
  if (!ok(d1) || !ok(d2) || d1 + d2 === 0) return err(c, 400, 'bad_count');
  const id = c.req.param('id') ?? '';
  const hit = await c.env.DB.prepare(
    `SELECT j.key AS k, j.value AS v FROM days, json_each(days.batches) j
     WHERE days.day = ?1 AND days.store_id = ?2 AND json_extract(j.value, '$.id') = ?3`,
  )
    .bind(day, store.id, id)
    .first<{ k: number; v: string }>();
  if (!hit) return err(c, 404, 'not_found');
  const cur = safeJson<Batch>(hit.v, {} as Batch);
  if (!cur.s?.startsWith('espresso') || cur.v) return err(c, 409, 'not_espresso');
  const now = Date.now();
  // Counters and the timestamp list are updated inside the UPDATE itself (not read-modify-write
  // in the Worker), so two taps at once, or a void/discard landing in between, can't overwrite
  // each other. st keeps the last 40 timestamps, as before.
  const p = `'$[' || CAST(?4 AS INTEGER) || ']`;
  const row = await c.env.DB.prepare(
    `UPDATE days SET batches = json_set(batches,
        ${p}.s1', COALESCE(json_extract(batches, ${p}.s1'), 0) + CAST(?5 AS INTEGER),
        ${p}.s2', COALESCE(json_extract(batches, ${p}.s2'), 0) + CAST(?6 AS INTEGER),
        ${p}.st', json((SELECT json_group_array(v) FROM (
          SELECT o, v FROM (
            SELECT o, v FROM (
              SELECT CAST(key AS INTEGER) AS o, value AS v FROM json_each(COALESCE(json_extract(batches, ${p}.st'), '[]'))
              UNION ALL
              SELECT 1000000 + n, CAST(?7 AS INTEGER) FROM (WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < ?5 + ?6) SELECT n FROM r)
            ) ORDER BY o DESC LIMIT 40
          ) ORDER BY o
        ))))
     WHERE day = ?1 AND store_id = ?2 AND json_extract(batches, ${p}.id') = ?3
       AND json_extract(batches, ${p}.v') IS NULL
     RETURNING json_extract(batches, ${p}') AS b`,
  )
    .bind(day, store.id, id, hit.k, d1, d2, now)
    .first<{ b: string }>();
  if (!row) return err(c, 409, 'conflict');
  return c.json({ now, batch: safeJson<Batch>(row.b, cur) });
});

/** Reset a tank to 00:00: its batch ends now and is logged as emptied (one row written). */
app.post('/api/batches/:id/empty', requireStore, async (c) => {
  const store = c.get('store');
  const { day } = await readBody<{ day?: string }>(c);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return err(c, 400, 'bad_day');
  const now = Date.now();
  const id = c.req.param('id') ?? '';
  const ok = await patchBatch(c.env, store.id, day, id, 'e', now, `json_extract(j.value, '$.v') IS NULL AND json_extract(j.value, '$.e') IS NULL`);
  if (ok) return c.json({ ok: true, e: now });
  // already reset (a double tap, or another tablet did it first): that is what was wanted, so report it as done
  const done = await c.env.DB.prepare(
    `SELECT json_extract(j.value, '$.e') AS e FROM days, json_each(days.batches) j
     WHERE days.day = ?1 AND days.store_id = ?2 AND json_extract(j.value, '$.id') = ?3 AND json_extract(j.value, '$.e') IS NOT NULL`,
  )
    .bind(day, store.id, id)
    .first<{ e: number }>();
  return done ? c.json({ ok: true, e: done.e, already: true }) : err(c, 409, 'cannot_empty');
});

/** SQL: rows of training accounts left out (their data is practice only). Codes are constants, not user input. */
const NOT_TRAINING = (col: string) => (TRAINING_STORES.length ? `${col} NOT IN (SELECT id FROM stores WHERE code IN (${TRAINING_STORES.map((c) => `'${c}'`).join(',')}))` : '1');

/**
 * Batch code prefixes in use and the bean each belongs to (EGB espresso, ESB ethiopian, BRM brazilian, ...):
 * the prefix most often entered for that bean, among prefixes entered at least 5 times.
 */
async function prefixOwners(env: Env): Promise<Map<string, BeanKey>> {
  const { results } = await env.DB.prepare(
    `SELECT bean, substr(batch, 1, 3) AS p, count(*) AS n FROM bean_changes WHERE ${NOT_TRAINING('store_id')} GROUP BY bean, p HAVING count(*) >= 5`,
  ).all<{ bean: BeanKey; p: string; n: number }>();
  const best = new Map<string, { bean: BeanKey; n: number }>();
  for (const r of results) if (r.n > (best.get(r.p)?.n ?? 0)) best.set(r.p, { bean: r.bean, n: r.n });
  return new Map([...best].map(([p, o]) => [p, o.bean]));
}

/**
 * For the app's own label reader, to check and fix what it reads on the tablet: prefix -> bean, and the bean prefix +
 * product number pairs entered at least 3 times ("EGB-0475", "ESB-0138", ...); a new product is read by the AI until then.
 */
app.get('/api/beans/prefixes', requireStore, async (c) => {
  if (!canScanBag(c.get('store').code)) return err(c, 403, 'scan_unavailable');
  const { results } = await c.env.DB.prepare(`SELECT batch, count(*) AS n FROM bean_changes WHERE ${NOT_TRAINING('store_id')} GROUP BY batch`).all<{ batch: string; n: number }>();
  const seen = new Map<string, number>();
  for (const r of results) {
    const f = batchFamily(r.batch);
    if (f) seen.set(f, (seen.get(f) ?? 0) + r.n);
  }
  const families = [...seen].filter(([, n]) => n >= 3).map(([f]) => f);
  return c.json({ owners: Object.fromEntries(await prefixOwners(c.env)), families });
});

/** How a scan went when the tablet read the label itself (no AI): logged only, to follow how often that works. */
app.post('/api/beans/scan-log', requireStore, async (c) => {
  const b = await readBody<{ how?: string; bean?: string; ms?: number; text?: string; batch?: string; prod?: string; exp?: string }>(c);
  const fields = JSON.stringify({ batch: b.batch, prod: b.prod, exp: b.exp }).slice(0, 200);
  console.log('scan-free', c.get('store').code, String(b.how).slice(0, 20), String(b.bean).slice(0, 12), Number(b.ms) || 0, fields, JSON.stringify(String(b.text ?? '').slice(0, 300)));
  return c.json({ ok: true });
});

/** Read batch number, production and expiry date from a photo of the bag label. Staff check the result before saving. */
app.post('/api/beans/scan', requireStore, async (c) => {
  const store = c.get('store');
  if (!c.env.AI || !canScanBag(store.code)) return err(c, 503, 'scan_unavailable');
  const b = await readBody<{ image?: string; bean?: string }>(c);
  const m = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.exec(String(b.image ?? ''));
  // the app shrinks photos to 1280 px first; anything far bigger is not from the app
  if (!m || b.image!.length > 1_500_000) return err(c, 400, 'bad_image');
  // each read costs Workers AI time: at most SCANS_PER_DAY per store per day
  try {
    const used = await c.env.DB.prepare(
      `INSERT INTO login_guard (key, fails, locked_until, updated_at) VALUES (?1, 1, 0, ?2)
       ON CONFLICT (key) DO UPDATE SET fails = fails + 1, updated_at = ?2 RETURNING fails`,
    )
      .bind(`scan:${store.id}:${dayKey(Date.now(), tz(c.env))}`, Date.now())
      .first<{ fails: number }>();
    if ((used?.fails ?? 0) > SCANS_PER_DAY) return err(c, 429, 'scan_limit');
  } catch (e) {
    if (!/no such table/i.test(String(e))) throw e;
  }
  const bean = BEAN_KEYS.includes(b.bean as BeanKey) ? (b.bean as BeanKey) : null;
  const owner = await prefixOwners(c.env);
  const beanPrefixes = [...owner].filter(([, o]) => o === bean).map(([p]) => p);
  const ai = c.env.AI;
  const res = await readBagLabel(async () => {
    try {
      const r = (await ai.run(LABEL_MODEL as keyof AiModels, labelRequest(b.image!) as never)) as { response?: unknown };
      return typeof r?.response === 'string' ? r.response : JSON.stringify(r?.response ?? '');
    } catch (e) {
      console.error('scan read failed', String(e));
      return null;
    }
  }, beanPrefixes, [...owner.keys()]);
  if (!res) return err(c, 502, 'scan_failed');
  const { batch, prod, exp } = res;
  console.log('scan', store.code, bean, JSON.stringify(res.reads), '->', batch, prod, exp);
  if (!batch && !prod && !exp) return err(c, 422, 'scan_unreadable');
  // the code belongs to another bean: the wrong bag was probably scanned
  const other = owner.get(batch.slice(0, 3));
  return c.json({ batch, prod, exp, ...(other && bean && other !== bean ? { looksLike: other } : {}) });
});

/** Change the current batch (lot) number of one bean for this store. */
app.put('/api/beans', requireStore, async (c) => {
  const store = c.get('store');
  const b = await readBody<{ bean?: string; batch?: string; by?: string; prod?: string; exp?: string }>(c);
  const bean = String(b.bean) as BeanKey;
  if (!BEAN_KEYS.includes(bean)) return err(c, 400, 'bad_bean');
  const batch = normalizeBatch(b.batch);
  if (!batch) return err(c, 400, 'bad_batch');
  const by = String(b.by ?? '').trim().slice(0, 40);
  // production and expiry date of the bag are required; an already expired bag is refused
  if (!isDay(b.prod) || !isDay(b.exp)) return err(c, 400, 'bad_dates');
  const today = dayKey(Date.now(), tz(c.env));
  if (b.prod > today) return err(c, 400, 'prod_in_future');
  if (b.exp < b.prod) return err(c, 400, 'exp_before_prod');
  if (b.exp < today) return err(c, 409, 'bag_expired', { exp: b.exp });
  // Only this bean's entry is written (json_set), and only if it is still what was read, so
  // changes to other beans, or a concurrent change to this one, are never overwritten.
  // The audit row is inserted only when the update applied. On a clash re-read and retry.
  let current = store.beans;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) {
      const row = await c.env.DB.prepare('SELECT beans FROM stores WHERE id = ?1').bind(store.id).first<{ beans: string }>();
      current = row?.beans ?? '{}';
    }
    const prev = safeJson<Partial<Record<BeanKey, BeanBatch>>>(current, {})[bean];
    const recent = [prev?.cur, ...(prev?.recent ?? [])].filter((x): x is string => !!x && x !== batch);
    const at = Date.now();
    const entry = JSON.stringify({ cur: batch, recent: [...new Set(recent)].slice(0, 6), at, by, prod: b.prod, exp: b.exp });
    const prevJson = prev === undefined ? null : JSON.stringify(prev);
    const [upd] = await c.env.DB.batch<{ beans: string }>([
      c.env.DB.prepare(
        `UPDATE stores SET beans = json_set(beans, '$.' || ?2, json(?3))
         WHERE id = ?1 AND json_extract(beans, '$.' || ?2) IS json(?4)
         RETURNING beans`,
      ).bind(store.id, bean, entry, prevJson),
      c.env.DB.prepare(
        `INSERT INTO bean_changes (store_id, bean, batch, by, at, prod, exp)
         SELECT ?1, ?2, ?3, ?4, ?5, ?7, ?8 WHERE json_extract((SELECT beans FROM stores WHERE id = ?1), '$.' || ?2) = json(?6)`,
      ).bind(store.id, bean, batch, by, at, entry, b.prod, b.exp),
    ]);
    const row = upd.results[0];
    if (row) return c.json({ beans: safeJson<Partial<Record<BeanKey, BeanBatch>>>(row.beans, {}) });
  }
  return err(c, 409, 'conflict');
});

/** Store changes its number of drip tanks; the store PIN is required (same lock-out as sign-in). */
app.put('/api/tanks', requireStore, async (c) => {
  const store = c.get('store');
  const b = await readBody<{ tanks?: Record<string, number>; pin?: string; force?: boolean }>(c);
  const now = Date.now();
  const denied = await checkStorePin(c, store, String(b.pin ?? '').trim(), 'bad_pin');
  if (denied) return denied;
  if (!b.tanks || typeof b.tanks !== 'object') return err(c, 400, 'bad_tanks');
  for (const [k, v] of Object.entries(b.tanks)) if (!/^(hot|iced)_drip:(ethiopian|brazilian)$/.test(k) || !isTanks(v)) return err(c, 400, 'bad_tanks');
  const t = Object.fromEntries(Object.entries(b.tanks).map(([k, v]) => [k, typeof v === 'number' ? v : packTanks(v)]));
  // a tank that still has coffee running cannot be removed
  const batches = await batchesFor(c.env, store.id, todayAndYesterday(c.env, now));
  const busy = batches.filter((x) => !x.v && !x.e && x.x > now && x.s.includes('_drip') && !tankList(t, x.s).includes(x.k ?? 1));
  // a removed tank that still has coffee: ask first; once confirmed its batch ends now (logged as emptied)
  if (busy.length && !b.force) return err(c, 409, 'tank_in_use', { slot: busy[0].s, tank: busy[0].k ?? 1, busy: [...new Set(busy.map((x) => `${x.s}#${x.k ?? 1}`))].map((v) => ({ slot: v.split('#')[0], tank: Number(v.split('#')[1]) })) });
  for (const x of busy) await patchBatch(c.env, store.id, dayKey(x.t, tz(c.env)), x.id, 'e', now, `json_extract(j.value, '$.e') IS NULL`);
  await c.env.DB.prepare('UPDATE stores SET tanks = ?1, fail_count = 0 WHERE id = ?2').bind(JSON.stringify(t), store.id).run();
  return c.json({ tanks: t });
});

/** Mark an item as not served at this store (N/A), or serve it again. */
app.put('/api/na', requireStore, async (c) => {
  const store = c.get('store');
  const b = await readBody<{ slot?: string; na?: boolean }>(c);
  const def = slotDef(String(b.slot));
  if (!def) return err(c, 400, 'bad_slot');
  const cur = new Set(safeJson<string[]>(store.na, []));
  if (b.na) cur.add(def.slot);
  else cur.delete(def.slot);
  const na = [...cur].sort();
  await c.env.DB.prepare('UPDATE stores SET na = ?1 WHERE id = ?2').bind(JSON.stringify(na), store.id).run();
  return c.json({ na });
});

app.put('/api/staff', requireStore, async (c) => {
  const store = c.get('store');
  const { names } = await readBody<{ names?: unknown }>(c);
  if (!Array.isArray(names)) return err(c, 400, 'bad_names');
  const clean = [...new Set(names.map((n) => String(n).trim().slice(0, 40)).filter(Boolean))].slice(0, 60);
  await c.env.DB.prepare('UPDATE stores SET staff = ?1 WHERE id = ?2').bind(JSON.stringify(clean), store.id).run();
  return c.json({ staff: clean });
});

/** Calibrations per day for the calendar dots (one row per stored day, at most 92). */
async function dayCounts(env: Env, storeId: number): Promise<Record<string, number>> {
  const from = dayKey(Date.now() - Number(env.RETENTION_DAYS || 92) * 24 * 3600 * 1000, tz(env));
  const { results } = await env.DB.prepare(
    `SELECT d.day AS day, SUM(CASE WHEN json_extract(j.value, '$.v') IS NULL THEN 1 ELSE 0 END) AS n
     FROM days d, json_each(d.batches) j
     WHERE d.store_id = ?1 AND d.day >= ?2
     GROUP BY d.day`,
  )
    .bind(storeId, from)
    .all<{ day: string; n: number }>();
  return Object.fromEntries(results.map((r) => [r.day, r.n]));
}

/** Production / expiry date of batch numbers (latest entry per batch, from any store: a batch code is one lot). */
async function lotDates(env: Env, raw: string | undefined, ownStore?: number): Promise<Record<string, { prod: string; exp: string }>> {
  const bns = [...new Set(String(raw ?? '').split(',').map((x) => x.trim().toUpperCase()).filter((x) => x && x.length <= 30))].slice(0, 40);
  if (!bns.length) return {};
  const { results } = await env.DB.prepare(
    `SELECT batch, prod, exp FROM bean_changes WHERE prod <> '' AND (${NOT_TRAINING('store_id')} OR store_id = ?${bns.length + 1}) AND batch IN (${bns.map((_, i) => `?${i + 1}`).join(',')}) GROUP BY batch HAVING at = MAX(at)`,
  )
    .bind(...bns, ownStore ?? -1)
    .all<{ batch: string; prod: string; exp: string }>();
  return Object.fromEntries(results.map((r) => [r.batch, { prod: r.prod, exp: r.exp }]));
}
app.get('/api/lots', requireStore, async (c) => c.json({ lots: await lotDates(c.env, c.req.query('bn'), c.get('store').id) }));
app.get('/api/admin/lots', requireAdmin, async (c) => c.json({ lots: await lotDates(c.env, c.req.query('bn'), Number(c.req.query('store')) || undefined) }));

app.get('/api/log/days', requireStore, async (c) => c.json({ days: await dayCounts(c.env, c.get('store').id) }));

app.get('/api/log', requireStore, async (c) => {
  const store = c.get('store');
  const day = c.req.query('day') ?? dayKey(Date.now(), tz(c.env));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return err(c, 400, 'bad_day');
  const [batches, checks, downs] = await Promise.all([batchesFor(c.env, store.id, [day]), checksFor(c.env, store.id, [day]), dayDowns(c.env, store.id, day)]);
  return c.json({ day, store: storeInfo(store), batches, checks, downs });
});

async function dayDowns(env: Env, storeId: number, day: string) {
  const { results } = await env.DB.prepare('SELECT id, slot, off_at, on_at, by_off, by_on FROM downtime WHERE store_id = ?1 AND day = ?2 ORDER BY off_at')
    .bind(storeId, day)
    .all<DownRow>();
  return results.map(toDown);
}

/** Turn an item's machine off (cleaning / maintenance): one row written. Its alarms stay silent until it is turned on. */
app.post('/api/downtime', requireStore, async (c) => {
  const store = c.get('store');
  const body = await readBody<{ slot?: string; staff?: string; fix?: unknown }>(c);
  const def = slotDef(String(body.slot));
  if (!def) return err(c, 400, 'bad_slot');
  const staff = String(body.staff ?? '').trim().slice(0, 40);
  if (!staff) return err(c, 400, 'no_staff');
  const open = await c.env.DB.prepare('SELECT id, slot, off_at, on_at, by_off, by_on FROM downtime WHERE store_id = ?1 AND slot = ?2 AND on_at IS NULL')
    .bind(store.id, def.slot)
    .first<DownRow>();
  const now = Date.now();
  if (open) return c.json({ now, down: toDown(open) }); // already off
  const row: DownRow = { id: randomId(), slot: def.slot, off_at: now, on_at: null, by_off: staff, by_on: '' };
  await c.env.DB.prepare('INSERT INTO downtime (id, store_id, day, slot, off_at, by_off) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(row.id, store.id, dayKey(now, tz(c.env)), row.slot, now, staff)
    .run();
  return c.json({ now, down: toDown(row) });
});

/** Turn it back on: closes the off period (one row updated). */
app.post('/api/downtime/:id/on', requireStore, async (c) => {
  const store = c.get('store');
  const body = await readBody<{ staff?: string; fix?: unknown }>(c);
  const staff = String(body.staff ?? '').trim().slice(0, 40);
  if (!staff) return err(c, 400, 'no_staff');
  const now = Date.now();
  const row = await c.env.DB.prepare(
    'UPDATE downtime SET on_at = ?1, by_on = ?2 WHERE id = ?3 AND store_id = ?4 AND on_at IS NULL RETURNING id, slot, off_at, on_at, by_off, by_on',
  )
    .bind(now, staff, c.req.param('id'), store.id)
    .first<DownRow>();
  if (!row) return err(c, 404, 'not_found');
  return c.json({ now, down: toDown(row) });
});

/** Save one grind & TDS check attempt: one row written. */
app.post('/api/checks', requireStore, async (c) => {
  const store = c.get('store');
  const body = await readBody<{ sh?: string; bean?: string; top?: number; mid?: number; base?: number; tds?: number; staff?: string; fix?: unknown }>(c);
  if (body.sh !== 'm' && body.sh !== 'e') return err(c, 400, 'bad_shift');
  if (!GRIND_BEANS.includes(body.bean as Bean)) return err(c, 400, 'bad_bean');
  if (!isValidCheckInput(body)) return err(c, 400, 'bad_check');
  const staff = String(body.staff ?? '').trim().slice(0, 40);
  if (!staff) return err(c, 400, 'no_staff');
  const now = Date.now();
  const g = diagnoseGrind(body.top!, body.mid!, body.base!);
  const r = diagnoseTds(body.tds!);
  const check: Check = {
    id: randomId(), sd: shiftOf(now, tz(c.env)).day, sh: body.sh, b: body.bean as Bean,
    top: body.top!, mid: body.mid!, base: body.base!, tds: body.tds!, g, r, ok: g === 'ok' && r === 'ok' ? 1 : 0, n: staff, at: now,
  };
  await c.env.DB.prepare(
    `INSERT INTO checks (id, store_id, sd, sh, bean, top, mid, base, tds, g, r, ok, by, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
  )
    .bind(check.id, store.id, check.sd, check.sh, check.b, check.top, check.mid, check.base, check.tds, g, r, check.ok, staff, now)
    .run();
  return c.json({ now, check });
});

// ---------------------------------------------------------------- daily water TDS (test stores only for now)

type WaterRow = { id: string; day: string; ppm: number; by: string; at: number };
async function waterFor(env: Env, storeId: number, day: string): Promise<Water[]> {
  const { results } = await env.DB.prepare('SELECT id, day, ppm, by, at FROM water_tds WHERE store_id = ?1 AND day = ?2 ORDER BY at')
    .bind(storeId, day)
    .all<WaterRow>();
  return results.map((r) => ({ id: r.id, d: r.day, ppm: r.ppm, n: r.by, at: r.at }));
}

/** Save one water TDS reading (ppm): one row written. */
app.post('/api/water', requireStore, async (c) => {
  const store = c.get('store');
  if (!canWaterTds(store.code)) return err(c, 403, 'not_enabled');
  const body = await readBody<{ ppm?: number; staff?: string }>(c);
  if (!isValidPpm(body.ppm)) return err(c, 400, 'bad_ppm');
  const staff = String(body.staff ?? '').trim().slice(0, 40);
  if (!staff) return err(c, 400, 'no_staff');
  const now = Date.now();
  const w: Water = { id: randomId(), d: shiftOf(now, tz(c.env)).day, ppm: body.ppm, n: staff, at: now };
  await c.env.DB.prepare('INSERT INTO water_tds (id, store_id, day, ppm, by, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(w.id, store.id, w.d, w.ppm, staff, now)
    .run();
  return c.json({ now, water: w, result: waterResult(w.ppm) });
});

app.post('/api/push/subscribe', requireStore, async (c) => {
  const store = c.get('store');
  const b = await readBody<{ endpoint?: string; keys?: { p256dh?: string; auth?: string } }>(c);
  if (!b.endpoint || !isPushEndpoint(b.endpoint) || !b.keys?.p256dh || !b.keys?.auth) return err(c, 400, 'bad_sub');
  // at most PUSH_SUBS_PER_STORE devices per store: the oldest is dropped (each one costs a request every alarm round)
  await c.env.DB.prepare(
    `DELETE FROM push_subs WHERE store_id = ?1 AND endpoint != ?2 AND endpoint NOT IN
       (SELECT endpoint FROM push_subs WHERE store_id = ?1 AND endpoint != ?2 ORDER BY created_at DESC LIMIT ?3)`,
  )
    .bind(store.id, b.endpoint, PUSH_SUBS_PER_STORE - 1)
    .run();
  await c.env.DB.prepare(
    `INSERT INTO push_subs (endpoint, store_id, p256dh, auth, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (endpoint) DO UPDATE SET store_id = excluded.store_id`,
  )
    .bind(b.endpoint, store.id, b.keys.p256dh, b.keys.auth, Date.now())
    .run();
  return c.json({ ok: true });
});

/** Sends a test notification to this device's subscription. */
app.post('/api/push/test', requireStore, async (c) => {
  if (!c.env.VAPID_PRIVATE_JWK || !c.env.VAPID_PUBLIC_KEY) return err(c, 400, 'push_not_configured');
  const { results } = await c.env.DB.prepare('SELECT endpoint FROM push_subs WHERE store_id = ?1 ORDER BY created_at DESC LIMIT 10')
    .bind(c.get('store').id)
    .all<{ endpoint: string }>();
  if (!results.length) return err(c, 404, 'no_subscription');
  const subject = c.env.PUBLIC_ORIGIN || new URL(c.req.url).origin;
  let sent = 0;
  for (const { endpoint } of results) {
    try {
      if (await sendTickle(endpoint, { publicKey: c.env.VAPID_PUBLIC_KEY, privateJwk: c.env.VAPID_PRIVATE_JWK, subject })) sent++;
      else await c.env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?1').bind(endpoint).run();
    } catch {
      /* ignore one bad endpoint */
    }
  }
  return c.json({ sent });
});

app.post('/api/push/unsubscribe', requireStore, async (c) => {
  const { endpoint } = await readBody<{ endpoint?: string }>(c);
  if (endpoint) await c.env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?1 AND store_id = ?2').bind(endpoint, c.get('store').id).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- admin (head office)

async function requireAdmin(c: Context<{ Bindings: Env }>, next: () => Promise<void>) {
  const s = await verifyToken<{ adm: number; iat: number; pw?: string }>(getCookie(c, ADMIN_COOKIE), c.env.SESSION_SECRET);
  if (!s?.adm || !(Date.now() - s.iat <= 7 * 24 * 3600 * 1000)) return err(c, 401, 'signed_out');
  // changing ADMIN_PASSWORD signs every admin device out
  if (!c.env.ADMIN_PASSWORD || s.pw !== (await adminPwTag(c.env.ADMIN_PASSWORD))) return err(c, 401, 'signed_out');
  await next();
}

/** A short fingerprint of the admin password kept in the admin cookie (not the password itself). */
const adminPwTag = async (pw: string) => (await sha256hex('admin-session:' + pw)).slice(0, 16);

app.post('/api/admin/login', async (c) => {
  const { password } = await readBody<{ password?: string }>(c);
  // wrong passwords are counted per visitor IP (10) and for everyone together (50) per 15 minutes
  const now = Date.now();
  const keys = [`adm:${clientIp(c)}`, 'adm:*'];
  const mine = await takeAttempt(c.env, keys[0], 10, now);
  const all = mine === null ? null : mine || (await takeAttempt(c.env, keys[1], 50, now));
  if (mine || all) return err(c, 429, 'locked', { until: mine || all });
  if (!c.env.ADMIN_PASSWORD || !password || !safeEqual(String(password), c.env.ADMIN_PASSWORD)) {
    await new Promise((r) => setTimeout(r, 800));
    return err(c, 401, 'bad_login');
  }
  await clearAttempts(c.env, [keys[0]]);
  const token = await signToken({ adm: 1, iat: now, pw: await adminPwTag(c.env.ADMIN_PASSWORD) }, c.env.SESSION_SECRET);
  setCookie(c, ADMIN_COOKIE, token, { ...cookieOpts(c), maxAge: 7 * 24 * 3600 });
  return c.json({ ok: true });
});

app.post('/api/admin/logout', (c) => {
  deleteCookie(c, ADMIN_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

app.get('/api/admin/overview', requireAdmin, async (c) => {
  const now = Date.now();
  const today = dayKey(now, tz(c.env));
  const [stores, stats, usageRow] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, code, name, name_ar, lat, lng, radius_m, espresso_mode, active, syrve_code, city, region, zone, sub_zone,
              area_manager, rom, location_type, drive_thru, coord_evidence, opening_date, source, synced_at, tanks, na, login_at, login_loc, login_dist,
              pin_hash != '' AS has_pin
       FROM stores ORDER BY code`,
    ).all(),
    c.env.DB.prepare(
      `SELECT d.store_id AS id,
              SUM(CASE WHEN json_extract(j.value, '$.v') IS NULL THEN 1 ELSE 0 END) AS logs,
              SUM(CASE WHEN json_extract(j.value, '$.v') IS NOT NULL THEN 1 ELSE 0 END) AS voided,
              SUM(CASE WHEN json_extract(j.value, '$.v') IS NULL THEN COALESCE(json_extract(j.value, '$.dl'), 0) ELSE 0 END) AS discarded_ml,
              SUM(CASE WHEN json_extract(j.value, '$.v') IS NULL AND json_extract(j.value, '$.s') LIKE 'iced_drip:%' THEN COALESCE(json_extract(j.value, '$.dl'), 0) ELSE 0 END) AS discarded_iced_ml,
              MAX(json_extract(j.value, '$.t')) AS last_at,
              SUM(CASE WHEN json_extract(j.value, '$.m') IS NOT NULL THEN 1 ELSE 0 END) AS located,
              SUM(CASE WHEN json_extract(j.value, '$.m') > COALESCE((SELECT radius_m FROM stores WHERE id = d.store_id), 500) + 100 THEN 1 ELSE 0 END) AS away,
              SUM(CASE WHEN json_extract(j.value, '$.nl') = 1 THEN 1 ELSE 0 END) AS unlocated
       FROM days d, json_each(d.batches) j WHERE d.day = ?1 GROUP BY d.store_id`,
    )
      .bind(today)
      .all(),
    c.env.DB.prepare(`SELECT v FROM meta WHERE k = 'usage'`).first<{ v: string }>(),
  ]);
  const limits = planLimits(c.env.PLAN);
  let usage = safeJson<UsageSnapshot | null>(usageRow?.v, null);
  // a reading taken for another plan period (e.g. the old daily free-tier one) is replaced right away
  if (usage && (usage.period ?? 'day') !== limits.period) {
    usage = null;
    if (c.env.ANALYTICS_TOKEN && c.env.ACCOUNT_ID) c.executionCtx.waitUntil(refreshUsage(c.env).then(() => undefined));
  }
  return c.json({
    now,
    today,
    stores: stores.results,
    stats: stats.results,
    usage,
    limits,
    warnAt: WARN_AT,
    analyticsConfigured: Boolean(c.env.ANALYTICS_TOKEN && c.env.ACCOUNT_ID),
  });
});

type StoreInput = {
  code?: string;
  name?: string;
  name_ar?: string;
  pin?: string;
  lat?: number | null;
  lng?: number | null;
  radius_m?: number;
  espresso_mode?: EspressoMode;
  active?: boolean;
  city?: string;
  region?: string;
  area_manager?: string;
  rom?: string;
  tanks?: Record<string, number>;
};

function validateStoreInput(b: StoreInput, creating: boolean): string | null {
  if (creating || b.code !== undefined) if (!/^[A-Z0-9-]{2,16}$/.test(String(b.code ?? '').toUpperCase())) return 'bad_code';
  if (creating || b.name !== undefined) if (!String(b.name ?? '').trim()) return 'bad_name';
  if (creating || b.pin) if (!/^\d{4,8}$/.test(String(b.pin ?? ''))) return 'bad_pin';
  if (b.lat != null && (typeof b.lat !== 'number' || Math.abs(b.lat) > 90)) return 'bad_location';
  if (b.lng != null && (typeof b.lng !== 'number' || Math.abs(b.lng) > 180)) return 'bad_location';
  if (b.radius_m !== undefined && !(Number.isInteger(b.radius_m) && b.radius_m >= 50 && b.radius_m <= 5000)) return 'bad_radius';
  if (b.espresso_mode !== undefined && !['pair', 'single'].includes(b.espresso_mode)) return 'bad_mode';
  if (b.tanks !== undefined) {
    if (!b.tanks || typeof b.tanks !== 'object') return 'bad_tanks';
    for (const [k, v] of Object.entries(b.tanks)) if (!/^(hot|iced)_drip:(ethiopian|brazilian)$/.test(k) || !isTanks(v)) return 'bad_tanks';
  }
  return null;
}

app.post('/api/admin/stores', requireAdmin, async (c) => {
  const b = await readBody<StoreInput>(c);
  const bad = validateStoreInput(b, true);
  if (bad) return err(c, 400, bad);
  const salt = newPinSalt(c.env);
  const hash = await pinHashFor(c.env, String(b.pin), salt);
  try {
    const r = await c.env.DB.prepare(
      `INSERT INTO stores (code, name, name_ar, pin_hash, pin_salt, lat, lng, radius_m, espresso_mode, created_at, tanks)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) RETURNING id`,
    )
      .bind(
        String(b.code).toUpperCase(),
        String(b.name).trim(),
        String(b.name_ar ?? '').trim(),
        hash,
        salt,
        b.lat ?? null,
        b.lng ?? null,
        b.radius_m ?? GEOFENCE_DEFAULT_M,
        b.espresso_mode ?? 'pair',
        Date.now(),
        JSON.stringify(b.tanks ?? {}),
      )
      .first<{ id: number }>();
    return c.json({ id: r?.id });
  } catch (e) {
    return String(e).includes('UNIQUE') ? err(c, 409, 'code_taken') : err(c, 500, 'failed');
  }
});

app.put('/api/admin/stores/:id', requireAdmin, async (c) => {
  const id = Number(c.req.param('id'));
  const b = await readBody<StoreInput>(c);
  const bad = validateStoreInput(b, false);
  if (bad) return err(c, 400, bad);
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = ?${vals.length}`);
  };
  if (b.code !== undefined) set('code', String(b.code).toUpperCase());
  if (b.name !== undefined) set('name', String(b.name).trim());
  if (b.name_ar !== undefined) set('name_ar', String(b.name_ar).trim());
  if ('lat' in b) set('lat', b.lat ?? null);
  if ('lng' in b) set('lng', b.lng ?? null);
  if (b.radius_m !== undefined) set('radius_m', b.radius_m);
  if (b.espresso_mode !== undefined) set('espresso_mode', b.espresso_mode);
  if (b.active !== undefined) set('active', b.active ? 1 : 0);
  for (const k of ['city', 'region', 'area_manager', 'rom'] as const) if (b[k] !== undefined) set(k, String(b[k]).trim().slice(0, 80));
  if (b.tanks !== undefined) set('tanks', JSON.stringify(b.tanks));
  if (b.pin) {
    const salt = newPinSalt(c.env);
    set('pin_salt', salt);
    set('pin_hash', await pinHashFor(c.env, String(b.pin), salt));
    sets.push('pin_ver = pin_ver + 1', 'fail_count = 0', 'locked_until = 0'); // signs out all devices of this store
  }
  if (!sets.length) return c.json({ ok: true });
  vals.push(id);
  try {
    await c.env.DB.prepare(`UPDATE stores SET ${sets.join(', ')} WHERE id = ?${vals.length}`)
      .bind(...vals)
      .run();
  } catch (e) {
    return String(e).includes('UNIQUE') ? err(c, 409, 'code_taken') : err(c, 500, 'failed');
  }
  return c.json({ ok: true });
});

app.get('/api/admin/log/days', requireAdmin, async (c) => c.json({ days: await dayCounts(c.env, Number(c.req.query('store'))) }));

app.get('/api/admin/log', requireAdmin, async (c) => {
  const id = Number(c.req.query('store'));
  const day = c.req.query('day') ?? dayKey(Date.now(), tz(c.env));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return err(c, 400, 'bad_day');
  const store = await c.env.DB.prepare('SELECT * FROM stores WHERE id = ?1').bind(id).first<StoreRow>();
  if (!store) return err(c, 404, 'not_found');
  const [batches, checks, downs] = await Promise.all([batchesFor(c.env, id, [day]), checksFor(c.env, id, [day]), dayDowns(c.env, id, day)]);
  return c.json({ day, store: storeInfo(store), batches, checks, downs });
});

/** Give stores a new random 6-digit PIN. Returns the PINs once (they are stored hashed). */
app.post('/api/admin/pins', requireAdmin, async (c) => {
  const { ids, onlyMissing } = await readBody<{ ids?: number[]; onlyMissing?: boolean }>(c);
  const { results } = await c.env.DB.prepare(`SELECT id, code, name, pin_hash FROM stores WHERE active = 1 ORDER BY code`).all<{
    id: number;
    code: string;
    name: string;
    pin_hash: string;
  }>();
  const targets = results.filter((s) => (ids?.length ? ids.includes(s.id) : true) && (!onlyMissing || !s.pin_hash));
  const out: { id: number; code: string; name: string; pin: string }[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const s of targets) {
    const pin = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const salt = newPinSalt(c.env);
    stmts.push(
      c.env.DB.prepare(
        `UPDATE stores SET pin_salt = ?1, pin_hash = ?2, pin_ver = pin_ver + 1, fail_count = 0, locked_until = 0 WHERE id = ?3`,
      ).bind(salt, await pinHashFor(c.env, pin, salt), s.id),
    );
    out.push({ id: s.id, code: s.code, name: s.name, pin });
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ pins: out });
});

/** Discarded drip per store and bean, for a range of days (max 92). */
app.get('/api/admin/waste', requireAdmin, async (c) => {
  const today = dayKey(Date.now(), tz(c.env));
  const from = c.req.query('from') ?? today;
  const to = c.req.query('to') ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return err(c, 400, 'bad_range');
  // per slot: [discarded ml, discard count, batches, dose-1 shots thrown, dose-2 shots thrown, espresso thrown (0.1 g), dose-1 / dose-2 shots thrown during service]
  const totals: Record<string, Record<string, number[]>> = {};
  // daily=1: the same numbers per day as well (to compare with the stores' own daily report)
  const days: Record<string, typeof totals> | undefined = c.req.query('daily') === '1' ? {} : undefined;
  const addTo = (all: typeof totals, sid: string, slot: string, v: number[]) => {
    const t = ((all[sid] ??= {})[slot] ??= [0, 0, 0, 0, 0, 0, 0, 0]);
    for (let i = 0; i < 8; i++) t[i] += v[i] ?? 0;
  };
  const add = (day: string, sid: string, slot: string, v: number[]) => {
    addTo(totals, sid, slot, v);
    if (days) addTo((days[day] ??= {}), sid, slot, v);
  };
  // finished days come from the nightly summary (1 row per day)
  const { results } = await c.env.DB.prepare('SELECT day, data FROM stats_daily WHERE day >= ?1 AND day <= ?2')
    .bind(from, to)
    .all<{ day: string; data: string }>();
  const covered = new Set(results.map((r) => r.day));
  for (const r of results) {
    const d = safeJson<Record<string, Record<string, number[]>>>(r.data, {});
    for (const [sid, slots] of Object.entries(d)) for (const [slot, v] of Object.entries(slots)) add(r.day, sid, slot, v);
  }
  // today (and any day not summarised yet) are computed live
  // only days that have logs but no saved summary yet (usually just today) are computed live
  const logged = await daysWithLogs(c.env, from, to);
  const missing: string[] = [];
  for (let d = from; d <= to && missing.length < 93; d = nextDay(d)) if (!covered.has(d) && d <= today && logged.has(d)) missing.push(d);
  for (const day of missing) {
    for (const r of await aggregateDay(c.env, day)) add(day, String(r.sid), r.slot, [r.ml, r.n, r.batches, r.w1, r.w2, r.wg, r.s1, r.s2]);
  }
  return c.json({ from, to, today, totals, days });
});

/** Grind & TDS check compliance per store over a range of shift days (max 92). */
app.get('/api/admin/checks', requireAdmin, async (c) => {
  const now = Date.now();
  const today = shiftOf(now, tz(c.env)).day;
  const from = c.req.query('from') ?? today;
  const to = c.req.query('to') ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return err(c, 400, 'bad_range');
  // checks expected per store: every shift in the range that is already past its grace hour, for both beans
  let expected = 0;
  for (let d = from, i = 0; d <= to && d <= today && i < 93; d = nextDay(d), i++) {
    for (const h of [4, 16]) {
      const start = Date.parse(`${d}T${String(h).padStart(2, '0')}:00:00Z`) - tz(c.env) * 60000;
      if (start >= CHECKS_SINCE_MS && start + CHECK_GRACE_MS <= now) expected += GRIND_BEANS.length;
    }
  }
  const { results } = await c.env.DB.prepare(
    `WITH a AS (
       SELECT store_id, sd, sh, bean, ok, g, r,
              ROW_NUMBER() OVER (PARTITION BY store_id, sd, sh, bean ORDER BY at DESC) AS last,
              ROW_NUMBER() OVER (PARTITION BY store_id, sd, sh, bean ORDER BY at) AS first,
              COUNT(*) OVER (PARTITION BY store_id, sd, sh, bean) AS tries
       FROM checks WHERE sd >= ?1 AND sd <= ?2)
     SELECT store_id AS sid, bean,
            SUM(last = 1) AS done,
            SUM(last = 1 AND ok = 1) AS passed,
            SUM(last = 1 AND ok = 0) AS failing,
            SUM(first = 1 AND ok = 0) AS failed_first,
            SUM(first = 1 AND g = 'coarse') AS coarse,
            SUM(first = 1 AND g = 'fine') AS fine,
            SUM(first = 1 AND g IN ('uneven', 'weigh')) AS uneven,
            SUM(first = 1 AND r = 'low') AS low,
            SUM(first = 1 AND r = 'high') AS high,
            SUM(last = 1 AND tries > 1) AS retested
     FROM a GROUP BY store_id, bean`,
  )
    .bind(from, to)
    .all<Record<string, number>>();
  return c.json({ from, to, today, expected, rows: results });
});

/** Water TDS over a range of days: every reading, newest first (small: one or two a day per test store). */
app.get('/api/admin/water', requireAdmin, async (c) => {
  const today = shiftOf(Date.now(), tz(c.env)).day;
  const from = c.req.query('from') ?? today;
  const to = c.req.query('to') ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return err(c, 400, 'bad_range');
  const { results } = await c.env.DB.prepare('SELECT store_id AS sid, day, ppm, by, at FROM water_tds WHERE day >= ?1 AND day <= ?2 ORDER BY at DESC LIMIT 5000')
    .bind(from, to)
    .all<{ sid: number; day: string; ppm: number; by: string; at: number }>();
  return c.json({ from, to, today, rows: results });
});

/** Results per bean batch over a range of days (max 92): one entry per store / batch / slot. */
app.get('/api/admin/batches', requireAdmin, async (c) => {
  const today = dayKey(Date.now(), tz(c.env));
  const from = c.req.query('from') ?? today;
  const to = c.req.query('to') ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return err(c, 400, 'bad_range');
  const acc = new Map<string, { sid: number; bn: string; slot: string; v: number[]; mn1: number | null; mx1: number | null; mn2: number | null; mx2: number | null; first: string; last: string }>();
  const add = (day: string, r: BatchRow) => {
    const key = `${r[0]}|${r[1]}|${r[2]}`;
    let e = acc.get(key);
    if (!e) acc.set(key, (e = { sid: r[0], bn: r[1], slot: r[2], v: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], mn1: null, mx1: null, mn2: null, mx2: null, first: day, last: day }));
    for (let i = 0; i < 8; i++) e.v[i] += Number(r[3 + i] ?? 0); // logs, ml, n, w1, w2, wg, sd1, sd2
    e.v[8] += Number(r[15] ?? 0); // dose 1 shots thrown during service
    e.v[9] += Number(r[16] ?? 0); // dose 2 shots thrown during service
    const lo = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.min(a, b));
    const hi = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.max(a, b));
    e.mn1 = lo(e.mn1, r[11]);
    e.mx1 = hi(e.mx1, r[12]);
    e.mn2 = lo(e.mn2, r[13]);
    e.mx2 = hi(e.mx2, r[14]);
    if (day < e.first) e.first = day;
    if (day > e.last) e.last = day;
  };
  const { results } = await c.env.DB.prepare('SELECT day, data FROM batch_daily WHERE day >= ?1 AND day <= ?2')
    .bind(from, to)
    .all<{ day: string; data: string }>();
  const covered = new Set(results.map((r) => r.day));
  for (const r of results) for (const row of safeJson<BatchRow[]>(r.data, [])) add(r.day, row);
  const logged = await daysWithLogs(c.env, from, to);
  for (let d = from, guard = 0; d <= to && d <= today && guard < 93; d = nextDay(d), guard++) {
    if (!covered.has(d) && logged.has(d)) for (const row of await aggregateBatchDay(c.env, d)) add(d, row);
  }
  // production / expiry date of each batch number (latest entry per bean + batch)
  const { results: dates } = await c.env.DB.prepare(
    `SELECT bean, batch, prod, exp FROM bean_changes WHERE prod <> '' AND ${NOT_TRAINING('store_id')} GROUP BY bean, batch HAVING at = MAX(at)`,
  ).all<{ bean: string; batch: string; prod: string; exp: string }>();
  return c.json({ from, to, rows: [...acc.values()], bags: dates });
});

app.post('/api/admin/usage/refresh', requireAdmin, async (c) => {
  if (!c.env.ANALYTICS_TOKEN || !c.env.ACCOUNT_ID) return err(c, 400, 'analytics_not_configured');
  const snap = await refreshUsage(c.env);
  return c.json({ usage: snap });
});

app.all('/api/*', (c) => err(c, 404, 'not_found'));

// ---------------------------------------------------------------- scheduled jobs

async function refreshUsage(env: Env): Promise<UsageSnapshot> {
  const snap = await fetchUsage(env.ACCOUNT_ID!, env.ANALYTICS_TOKEN!, planLimits(env.PLAN).period);
  await env.DB.prepare(`INSERT INTO meta (k, v) VALUES ('usage', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v`)
    .bind(JSON.stringify(snap))
    .run();
  return snap;
}

const REMINDER_SPREAD = 5;

/** Once per shift, an hour after it starts: stores that have not done their grind check (to be reminded). */
async function checkReminderStores(env: Env, scheduled: number): Promise<number[]> {
  const minute = Math.floor(scheduled / 60000) * 60000;
  const cur = shiftOf(minute, tz(env));
  // spread over 5 minutes (a fifth of the stores each minute) so no single run sends every notification
  const slot = (minute - cur.start - CHECK_GRACE_MS) / 60000;
  if (slot < 0 || slot >= REMINDER_SPREAD || cur.start < CHECKS_SINCE_MS) return [];
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT s.id AS sid, s.na, s.espresso_mode,
            (SELECT group_concat(DISTINCT bean) FROM checks k WHERE k.store_id = s.id AND k.sd = ?1 AND k.sh = ?2) AS done
     FROM push_subs p JOIN stores s ON s.id = p.store_id
     WHERE s.active = 1 AND p.store_id % ?3 = ?4`,
  )
    .bind(cur.day, cur.sh, REMINDER_SPREAD, slot)
    .all<{ sid: number; na: string; espresso_mode: EspressoMode; done: string | null }>();
  // remind only stores that still miss a bean they actually serve
  return results.filter((r) => checkBeans(r).some((b) => !(r.done ?? '').split(',').includes(b))).map((r) => r.sid);
}

/** Stores with a batch that expired during the last minute (to be tickled). */
async function expiredBatchStores(env: Env, scheduled: number): Promise<number[]> {
  const end = Math.floor(scheduled / 60000) * 60000;
  const start = end - 60000;
  const [today, yesterday] = todayAndYesterday(env, end);
  // Batches that expired during the last minute and were not replaced by a newer batch of the same slot.
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT d.store_id AS sid
     FROM days d, json_each(d.batches) j
     WHERE d.day IN (?1, ?2)
       AND json_extract(j.value, '$.x') > ?3 AND json_extract(j.value, '$.x') <= ?4
       AND json_extract(j.value, '$.v') IS NULL
       AND json_extract(j.value, '$.e') IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM json_each(d.batches) k
         WHERE json_extract(k.value, '$.s') = json_extract(j.value, '$.s')
           AND COALESCE(json_extract(k.value, '$.k'), 1) = COALESCE(json_extract(j.value, '$.k'), 1)
           AND json_extract(k.value, '$.t') > json_extract(j.value, '$.t')
           AND json_extract(k.value, '$.v') IS NULL)
       AND NOT EXISTS (
         SELECT 1 FROM downtime o
         WHERE o.store_id = d.store_id AND o.slot = json_extract(j.value, '$.s')
           AND o.off_at <= json_extract(j.value, '$.x') AND (o.on_at IS NULL OR o.on_at >= json_extract(j.value, '$.x')))`,
  )
    .bind(today, yesterday, start, end)
    .all<{ sid: number }>();
  return results.map((r) => r.sid);
}

/**
 * Workers Free allows 50 subrequests per invocation; past that every fetch throws (and the
 * catch below would swallow it, so those devices silently got nothing). The minute job makes
 * at most 5 D1 calls (2 store lookups, 1 backlog + subscription batch, 1 backlog write,
 * 1 cleanup batch), so cap push fetches at 40 to stay at <= 45 in total.
 */
const MAX_PUSHES_PER_RUN = 40;
/** Endpoints beyond the cap wait in meta('push_pending') for the next minute. */
const PUSH_BACKLOG_KEY = 'push_pending';

/** Every-minute job: expiry tickles and grind-check reminders, sent as one capped fan-out. */
async function minutePushes(env: Env, scheduled: number) {
  if (!env.VAPID_PRIVATE_JWK || !env.VAPID_PUBLIC_KEY) return;
  const [expired, reminders] = await Promise.all([expiredBatchStores(env, scheduled), checkReminderStores(env, scheduled)]);
  await tickleStores(env, [...new Set([...expired, ...reminders])]);
}

async function tickleStores(env: Env, ids: number[]) {
  if (!env.VAPID_PRIVATE_JWK || !env.VAPID_PUBLIC_KEY) return;
  // One D1 call: the backlog left by an earlier run, and the subscriptions of the given stores
  // plus those backlog endpoints that are still subscribed. Backlog goes first so a deferred
  // device waits at most a minute or two.
  const pendingSql = `SELECT value FROM json_each(COALESCE((SELECT v FROM meta WHERE k = '${PUSH_BACKLOG_KEY}'), '[]'))`;
  const storeSql = ids.length ? `store_id IN (${ids.map((_, i) => `?${i + 1}`).join(',')}) OR ` : '';
  const [backlogRes, subsRes] = await env.DB.batch<{ n: number } | { endpoint: string }>([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM (${pendingSql})`),
    env.DB.prepare(
      `SELECT endpoint FROM push_subs WHERE ${storeSql}endpoint IN (${pendingSql})
       ORDER BY endpoint IN (${pendingSql}) DESC, created_at`,
    ).bind(...ids),
  ]);
  const hadBacklog = ((backlogRes.results[0] as { n: number } | undefined)?.n ?? 0) > 0;
  const subs = subsRes.results as { endpoint: string }[];
  if (!subs.length && !hadBacklog) return;
  const now = subs.slice(0, MAX_PUSHES_PER_RUN);
  const later = subs.slice(MAX_PUSHES_PER_RUN).map((r) => r.endpoint);
  if (later.length || hadBacklog) {
    await env.DB.prepare(`INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v`)
      .bind(PUSH_BACKLOG_KEY, JSON.stringify(later))
      .run();
  }
  if (later.length) console.warn(`push fan-out capped: sending ${now.length}, deferred ${later.length} to next minute`);
  const subject = env.PUBLIC_ORIGIN || 'https://hm-calibration.workers.dev';
  const gone: string[] = [];
  await Promise.all(
    now.map(async ({ endpoint }) => {
      try {
        const alive = await sendTickle(endpoint, { publicKey: env.VAPID_PUBLIC_KEY, privateJwk: env.VAPID_PRIVATE_JWK!, subject });
        if (!alive) gone.push(endpoint);
      } catch {
        /* network hiccup: try again next expiry */
      }
    }),
  );
  if (gone.length) {
    await env.DB.batch(gone.map((e) => env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?1').bind(e)));
  }
}

/** Days in a range that have any logs (one small indexed query). */
async function daysWithLogs(env: Env, from: string, to: string) {
  const { results } = await env.DB.prepare('SELECT DISTINCT day FROM days WHERE day >= ?1 AND day <= ?2').bind(from, to).all<{ day: string }>();
  return new Set(results.map((r) => r.day));
}

function nextDay(day: string) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Per store / item totals for one day (?1), computed inside the database. Reset batches are ignored. */
const DAY_AGG_SQL = `SELECT d.store_id AS sid, json_extract(j.value, '$.s') AS slot,
            SUM(COALESCE(json_extract(j.value, '$.dl'), 0)) AS ml,
            SUM(CASE WHEN COALESCE(json_extract(j.value, '$.dl'), 0) > 0 THEN 1 ELSE 0 END) AS n,
            COUNT(*) AS batches,
            SUM(COALESCE(json_extract(j.value, '$.w1'), 0)) AS w1,
            SUM(COALESCE(json_extract(j.value, '$.w2'), 0)) AS w2,
            SUM(COALESCE(json_extract(j.value, '$.wg'),
                COALESCE(json_extract(j.value, '$.w1'), 0) * 188 + COALESCE(json_extract(j.value, '$.w2'), 0) * 258)) AS wg,
            SUM(COALESCE(json_extract(j.value, '$.s1'), 0)) AS s1,
            SUM(COALESCE(json_extract(j.value, '$.s2'), 0)) AS s2
     FROM days d, json_each(d.batches) j
     WHERE d.day = ?1 AND json_extract(j.value, '$.v') IS NULL
     GROUP BY d.store_id, slot`;

/** Per store / bean batch / item totals for one day (?1). */
const BATCH_AGG_SQL = `SELECT d.store_id AS sid, json_extract(j.value, '$.bn') AS bn, json_extract(j.value, '$.s') AS slot,
            COUNT(*) AS logs,
            SUM(COALESCE(json_extract(j.value, '$.dl'), 0)) AS ml,
            SUM(CASE WHEN COALESCE(json_extract(j.value, '$.dl'), 0) > 0 THEN 1 ELSE 0 END) AS n,
            SUM(COALESCE(json_extract(j.value, '$.w1'), 0)) AS w1,
            SUM(COALESCE(json_extract(j.value, '$.w2'), 0)) AS w2,
            SUM(COALESCE(json_extract(j.value, '$.wg'),
                COALESCE(json_extract(j.value, '$.w1'), 0) * 188 + COALESCE(json_extract(j.value, '$.w2'), 0) * 258)) AS wg,
            SUM(COALESCE(json_extract(j.value, '$.d1'), 0)) AS sd1,
            SUM(COALESCE(json_extract(j.value, '$.d2'), 0)) AS sd2,
            MIN(json_extract(j.value, '$.d1')) AS mn1, MAX(json_extract(j.value, '$.d1')) AS mx1,
            MIN(json_extract(j.value, '$.d2')) AS mn2, MAX(json_extract(j.value, '$.d2')) AS mx2,
            SUM(COALESCE(json_extract(j.value, '$.s1'), 0)) AS s1, SUM(COALESCE(json_extract(j.value, '$.s2'), 0)) AS s2
     FROM days d, json_each(d.batches) j
     WHERE d.day = ?1 AND json_extract(j.value, '$.v') IS NULL AND json_extract(j.value, '$.bn') IS NOT NULL
     GROUP BY d.store_id, bn, slot`;

/**
 * The nightly summaries are built and saved entirely inside the database (no rows come back to the
 * Worker), which keeps the nightly run's CPU time tiny on the free plan.
 */
const SAVE_DAY_SQL = `INSERT INTO stats_daily (day, data)
  SELECT ?1, COALESCE((SELECT json_group_object(sid, json(slots)) FROM (
    SELECT sid, json_group_object(slot, json_array(ml, n, batches, w1, w2, wg, s1, s2)) AS slots
    FROM (${DAY_AGG_SQL}) GROUP BY sid)), '{}') WHERE 1
  ON CONFLICT (day) DO UPDATE SET data = excluded.data`;
const SAVE_BATCH_SQL = `INSERT INTO batch_daily (day, data)
  SELECT ?1, COALESCE((SELECT json_group_array(json_array(sid, bn, slot, logs, ml, n, w1, w2, wg, sd1, sd2, mn1, mx1, mn2, mx2, s1, s2))
    FROM (${BATCH_AGG_SQL})), '[]') WHERE 1
  ON CONFLICT (day) DO UPDATE SET data = excluded.data`;

/** Totals for one day, computed inside the database (keeps Worker CPU tiny). Reset batches are ignored. */
async function aggregateDay(env: Env, day: string) {
  const { results } = await env.DB.prepare(DAY_AGG_SQL)
    .bind(day)
    .all<{ sid: number; slot: string; ml: number; n: number; batches: number; w1: number; w2: number; wg: number; s1: number; s2: number }>();
  return results;
}

type BatchRow = [number, string, string, number, number, number, number, number, number, number, number, number | null, number | null, number | null, number | null, number?, number?];

/** Per store / batch / slot totals for one day, computed inside the database. Reset batches are ignored. */
async function aggregateBatchDay(env: Env, day: string): Promise<BatchRow[]> {
  const { results } = await env.DB.prepare(BATCH_AGG_SQL)
    .bind(day)
    .all<Record<string, number | string | null>>();
  return results.map((r) => [
    Number(r.sid), String(r.bn), String(r.slot), Number(r.logs), Number(r.ml), Number(r.n), Number(r.w1), Number(r.w2), Number(r.wg),
    Number(r.sd1), Number(r.sd2), r.mn1 as number | null, r.mx1 as number | null, r.mn2 as number | null, r.mx2 as number | null,
    Number(r.s1 ?? 0), Number(r.s2 ?? 0),
  ]);
}

/** Nightly: summarise yesterday (and fill any gaps in the last week), then delete data older than 92 days. */
async function nightly(env: Env) {
  const now = Date.now();
  const days: string[] = [];
  for (let i = 1; i <= 7; i++) days.push(dayKey(now - i * 24 * 3600 * 1000, tz(env)));
  const inList = days.map((_, i) => `?${i + 1}`).join(',');
  // yesterday is always (re)built; earlier days in the week only if a summary is missing and there were logs
  const [{ results: have }, { results: logged }] = await env.DB.batch([
    env.DB.prepare(`SELECT day FROM stats_daily WHERE day IN (${inList}) AND day IN (SELECT day FROM batch_daily)`).bind(...days),
    env.DB.prepare(`SELECT DISTINCT day FROM days WHERE day IN (${inList})`).bind(...days),
  ]) as [D1Result<{ day: string }>, D1Result<{ day: string }>];
  const done = new Set(have.map((r) => r.day));
  const withLogs = new Set(logged.map((r) => r.day));
  const todo = days.filter((d, i) => i === 0 || (!done.has(d) && withLogs.has(d)));
  const keep = Number(env.RETENTION_DAYS || 92);
  const cutoff = dayKey(now - keep * 24 * 3600 * 1000, tz(env));
  await env.DB.batch([
    ...todo.flatMap((d) => [env.DB.prepare(SAVE_DAY_SQL).bind(d), env.DB.prepare(SAVE_BATCH_SQL).bind(d)]),
    env.DB.prepare('DELETE FROM days WHERE day < ?1').bind(cutoff),
    env.DB.prepare('DELETE FROM stats_daily WHERE day < ?1').bind(cutoff),
    env.DB.prepare('DELETE FROM batch_daily WHERE day < ?1').bind(cutoff),
    env.DB.prepare('DELETE FROM checks WHERE sd < ?1').bind(cutoff),
    env.DB.prepare('DELETE FROM downtime WHERE day < ?1 AND on_at IS NOT NULL').bind(cutoff),
  ]);
  // water TDS readings (kept apart: a failure here must not stop the rest of the clean-up)
  try {
    await env.DB.prepare('DELETE FROM water_tds WHERE day < ?1').bind(cutoff).run();
  } catch {
    /* table not created yet */
  }
  // sign-in and scan counters older than two days are no longer needed (kept apart: the table may not exist yet)
  try {
    await env.DB.prepare('DELETE FROM login_guard WHERE updated_at < ?1 AND locked_until < ?2').bind(now - 2 * 24 * 3600 * 1000, now).run();
  } catch {
    /* migration 0009 not applied yet */
  }
}

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (event.cron === '30 21 * * *') ctx.waitUntil(nightly(env));
    else if (event.cron === '7 */3 * * *') {
      if (env.ANALYTICS_TOKEN && env.ACCOUNT_ID) ctx.waitUntil(refreshUsage(env).then(() => undefined));
    } else {
      ctx.waitUntil(minutePushes(env, event.scheduledTime));
    }
  },
} satisfies ExportedHandler<Env>;
