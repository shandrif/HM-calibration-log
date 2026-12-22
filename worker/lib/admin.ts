// Head-office sign-in check, shared by the live Worker and the test page.
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Env } from '../index';
import { sha256hex, verifyToken } from './crypto';

export const ADMIN_COOKIE = 'hm_a';

/** A short fingerprint of the admin password kept in the admin cookie (not the password itself). */
export const adminPwTag = async (pw: string) => (await sha256hex('admin-session:' + pw)).slice(0, 16);

export async function requireAdmin<E extends Env>(c: Context<{ Bindings: E }>, next: () => Promise<void>) {
  const out = () => c.json({ error: 'signed_out' }, 401);
  const s = await verifyToken<{ adm: number; iat: number; pw?: string }>(getCookie(c, ADMIN_COOKIE), c.env.SESSION_SECRET);
  if (!s?.adm || !(Date.now() - s.iat <= 7 * 24 * 3600 * 1000)) return out();
  // changing ADMIN_PASSWORD signs every admin device out
  if (!c.env.ADMIN_PASSWORD || s.pw !== (await adminPwTag(c.env.ADMIN_PASSWORD))) return out();
  await next();
}
