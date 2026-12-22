// Entry of the separate test Worker (wrangler.test.jsonc): the admin test page on live data, read-only.
// Only the calls below are answered. Sign-in never gets the live database, and the two reads it does get don't write.
import { Hono } from 'hono';
import live, { type Env } from './index';

/** No tables at all: the sign-in counters are skipped (the test password is long and random). */
const NO_DB = {
  prepare() {
    throw new Error('no such table: test page is read-only');
  },
} as unknown as D1Database;

const app = new Hono<{ Bindings: Env }>();
app.on('POST', ['/api/admin/login', '/api/admin/logout'], (c) => live.fetch(c.req.raw, { ...c.env, DB: NO_DB }, c.executionCtx));
app.on('GET', ['/api/admin/overview', '/api/admin/waste'], (c) => live.fetch(c.req.raw, c.env, c.executionCtx));
app.all('*', (c) => c.json({ error: 'read_only_test' }, 403));

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
