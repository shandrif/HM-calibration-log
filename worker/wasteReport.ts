// Receives the stores' daily wastage report from the scheduled project and hands it to the admin page.
import { Hono } from 'hono';
import { dayKey } from '../shared/config';
import { parseReport, type ReportLine } from '../shared/wasteReport';
import type { Env } from './index';
import { requireAdmin } from './lib/admin';
import { safeEqual } from './lib/crypto';

export interface ReportEnv extends Env {
  REPORTS: D1Database;
  /** The sender's key. It can only add reports: it opens nothing else. */
  REPORT_KEY?: string;
}

const MAX_BYTES = 2_000_000;
const MAX_ROWS = 5000;
const MAX_KG = 100; // one store, one bean, one day: more than this means grams were sent as kg
const MIN_STORES = 50; // fewer stores in a day means a broken or unfinished export (about 95 report)
const KEEP_DAYS = 92;
const SHOW_DAYS = 31;
const DAY_MS = 24 * 3600 * 1000;

type Row = { date?: unknown; store?: unknown; bean?: unknown; kg?: unknown; sar?: unknown; code?: unknown };

/** Checks everything first: a report is saved whole or not at all. */
export function checkReport(rows: unknown, today: string, oldest: string): { lines: ReportLine[] } | { problems: string[] } {
  if (!Array.isArray(rows) || !rows.length) return { problems: ['"rows" must be a list with at least one row'] };
  if (rows.length > MAX_ROWS) return { problems: [`too many rows (${rows.length}, at most ${MAX_ROWS})`] };
  const cells = (rows as (Row | null)[]).map((r) => [r?.date, r?.store, r?.bean, r?.kg, r?.sar, r?.code]);
  const parsed = parseReport([['Date', 'Store', 'Bean', 'Wasted (kg)', 'Value (SAR)', 'Store code'], ...cells])!;
  const problems = parsed.skipped.map((s) => `row ${s.row - 1}: ${s.why}`);
  if (parsed.lines.length + parsed.skipped.length < rows.length) problems.push('some rows are empty');
  const seen = new Set<string>();
  const stores = new Map<string, Set<string>>();
  for (const l of parsed.lines) {
    const who = `${l.day} ${l.store || l.code} ${l.bean}`;
    if (l.day > today || l.day < oldest) problems.push(`${who}: date must be from ${oldest} to ${today}`);
    if (l.grams > MAX_KG * 1000) problems.push(`${who}: ${l.grams / 1000} kg is too much; send kg, not grams`);
    const store = l.code || l.store;
    const key = `${l.day}|${store}|${l.bean}`;
    if (seen.has(key)) problems.push(`${who}: sent twice; send one row with the day's total`);
    seen.add(key);
    stores.set(l.day, (stores.get(l.day) ?? new Set()).add(store));
  }
  for (const [day, s] of stores) if (s.size < MIN_STORES) problems.push(`${day}: only ${s.size} stores; a full day has about 95`);
  return problems.length ? { problems } : { lines: parsed.lines };
}

export const reports = new Hono<{ Bindings: ReportEnv }>();

reports.post('/api/wastage-report', async (c) => {
  const key = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1];
  if (!c.env.REPORT_KEY || !key || !safeEqual(key.trim(), c.env.REPORT_KEY)) return c.json({ error: 'bad_key' }, 401);
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: 'too_large' }, 413);
  let body: { rows?: unknown } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* answered below */
  }
  const now = Date.now();
  const tz = Number(c.env.TZ_OFFSET_MIN || 180);
  const oldest = dayKey(now - (KEEP_DAYS - 1) * DAY_MS, tz);
  const r = checkReport(body?.rows, dayKey(now, tz), oldest);
  if ('problems' in r) return c.json({ saved: false, error: 'bad_report', problem_count: r.problems.length, problems: r.problems.slice(0, 20) }, 422);
  const byDay = new Map<string, ReportLine[]>();
  for (const l of r.lines) byDay.set(l.day, [...(byDay.get(l.day) ?? []), l]);
  await c.env.REPORTS.batch([
    ...[...byDay].map(([day, lines]) =>
      c.env.REPORTS.prepare(
        `INSERT INTO waste_reports (day, received_at, lines) VALUES (?1, ?2, ?3)
         ON CONFLICT (day) DO UPDATE SET received_at = excluded.received_at, lines = excluded.lines`,
      ).bind(day, now, JSON.stringify(lines)),
    ),
    c.env.REPORTS.prepare('DELETE FROM waste_reports WHERE day < ?1').bind(oldest),
  ]);
  return c.json({
    saved: true,
    days: [...byDay].sort().map(([day, lines]) => ({
      day,
      rows: lines.length,
      stores: new Set(lines.map((l) => l.code || l.store)).size,
      kg: Math.round(lines.reduce((a, l) => a + l.grams, 0)) / 1000,
    })),
  });
});

/** The saved reports of the last 31 days, newest first. */
reports.get('/api/admin/wastage-report', requireAdmin, async (c) => {
  const from = dayKey(Date.now() - (SHOW_DAYS - 1) * DAY_MS, Number(c.env.TZ_OFFSET_MIN || 180));
  const { results } = await c.env.REPORTS.prepare('SELECT day, received_at, lines FROM waste_reports WHERE day >= ?1 ORDER BY day DESC')
    .bind(from)
    .all<{ day: string; received_at: number; lines: string }>();
  return c.json({ days: results.map((r) => ({ day: r.day, at: r.received_at, lines: JSON.parse(r.lines) as ReportLine[] })) });
});
