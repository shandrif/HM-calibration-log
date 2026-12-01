// Reads account-wide usage from Cloudflare's analytics API (needs an Analytics:Read token)
// so head office sees how close the account is to its plan's allowance.
//
// The plan is set by the PLAN var in wrangler.jsonc ("free" or "paid"):
// - free: hard daily limits that reset at 00:00 UTC
// - paid (Workers Paid): monthly included usage; going over is billed, nothing stops

export type Plan = 'free' | 'paid';
export interface Limits {
  plan: Plan;
  period: 'day' | 'month';
  requests: number;
  rowsRead: number;
  rowsWritten: number;
  storageBytes: number;
}
export const PLAN_LIMITS: Record<Plan, Limits> = {
  free: {
    plan: 'free',
    period: 'day',
    requests: 100_000, // Workers requests / day
    rowsRead: 5_000_000, // D1 rows read / day
    rowsWritten: 100_000, // D1 rows written / day
    storageBytes: 5 * 1024 ** 3, // D1 storage
  },
  paid: {
    plan: 'paid',
    period: 'month',
    requests: 10_000_000, // Workers requests included / month
    rowsRead: 25_000_000_000, // D1 rows read included / month
    rowsWritten: 50_000_000, // D1 rows written included / month
    storageBytes: 5 * 1024 ** 3, // D1 storage included
  },
};
export const planLimits = (plan?: string): Limits => PLAN_LIMITS[plan === 'free' ? 'free' : 'paid'];
export const WARN_AT = 0.7;

export interface UsageSnapshot {
  at: number;
  day: string; // first UTC day counted: today (free plan) or the 1st of this month (paid plan)
  period?: 'day' | 'month';
  requests: number;
  rowsRead: number;
  rowsWritten: number;
  storageBytes: number;
  byScript: Record<string, number>;
  error?: string;
}

export async function fetchUsage(accountId: string, token: string, period: 'day' | 'month' = 'day'): Promise<UsageSnapshot> {
  const today = new Date().toISOString().slice(0, 10);
  const day = period === 'month' ? `${today.slice(0, 8)}01` : today;
  const query = `query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){
    workersInvocationsAdaptive(limit:100,filter:{date_geq:$d}){sum{requests} dimensions{scriptName}}
    d1AnalyticsAdaptiveGroups(limit:100,filter:{date_geq:$d}){sum{rowsRead rowsWritten}}
    d1StorageAdaptiveGroups(limit:100,filter:{date_geq:$d}){max{databaseSizeBytes} dimensions{databaseId}}
  }}}`;
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { a: accountId, d: day } }),
  });
  const snap: UsageSnapshot = { at: Date.now(), day, period, requests: 0, rowsRead: 0, rowsWritten: 0, storageBytes: 0, byScript: {} };
  if (!res.ok) return { ...snap, error: `HTTP ${res.status}` };
  const json = (await res.json()) as any;
  const acc = json?.data?.viewer?.accounts?.[0];
  if (!acc) return { ...snap, error: json?.errors?.[0]?.message ?? 'no data' };
  for (const r of acc.workersInvocationsAdaptive ?? []) {
    snap.requests += r.sum.requests;
    snap.byScript[r.dimensions.scriptName] = (snap.byScript[r.dimensions.scriptName] ?? 0) + r.sum.requests;
  }
  for (const r of acc.d1AnalyticsAdaptiveGroups ?? []) {
    snap.rowsRead += r.sum.rowsRead;
    snap.rowsWritten += r.sum.rowsWritten;
  }
  const perDb = new Map<string, number>();
  for (const r of acc.d1StorageAdaptiveGroups ?? []) perDb.set(r.dimensions.databaseId, Math.max(perDb.get(r.dimensions.databaseId) ?? 0, r.max.databaseSizeBytes));
  snap.storageBytes = [...perDb.values()].reduce((a, b) => a + b, 0);
  return snap;
}
