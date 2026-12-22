// Entry of the separate test Worker (wrangler.test.jsonc): the admin test page. Live data is only read; the stores'
// wastage reports it receives go to its own test database.
// Only the calls below are answered. Sign-in never gets the live database, and the two reads it does get don't write.
import { Hono } from 'hono';
import live from './index';
import { reports, type ReportEnv } from './wasteReport';

/** No tables at all: the sign-in counters are skipped (the test password is long and random). */
const NO_DB = {
  prepare() {
    throw new Error('no such table: test page is read-only');
  },
} as unknown as D1Database;

const app = new Hono<{ Bindings: ReportEnv }>();
// the stores' daily report: saved in the test database only
app.route('/', reports);
app.on('POST', ['/api/admin/login', '/api/admin/logout'], (c) => live.fetch(c.req.raw, { ...c.env, DB: NO_DB }, c.executionCtx));
app.on('GET', ['/api/admin/overview', '/api/admin/waste'], (c) => live.fetch(c.req.raw, c.env, c.executionCtx));
app.all('*', (c) => c.json({ error: 'read_only_test' }, 403));

export default { fetch: app.fetch } satisfies ExportedHandler<ReportEnv>;
