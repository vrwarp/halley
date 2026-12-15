import type { MiddlewareHandler } from 'hono';
import { ignore } from './log.js';

/**
 * The address of the request as the browser saw it (`X-Forwarded-Host` behind a reverse proxy,
 * else `Host`), lower-cased.
 */
function requestHost(headers: { host?: string | null; forwardedHost?: string | null }): string {
  return ((headers.forwardedHost || '').split(',')[0]?.trim() || headers.host || '').toLowerCase();
}

/**
 * Whether `origin` is the app's own: the host the request was sent to, or the configured public
 * address. A missing `Origin` is not judged here; `null` and anything unparseable are not the app's.
 */
export function isAppOrigin(
  origin: string,
  headers: { host?: string | null; forwardedHost?: string | null },
  publicUrl?: string,
): boolean {
  try {
    const originHost = new URL(origin).host.toLowerCase();
    if (!originHost) return false;
    const reqHost = requestHost(headers);
    if (reqHost && originHost === reqHost) return true;
    if (publicUrl) {
      const pubHost = new URL(publicUrl).host.toLowerCase();
      if (pubHost && originHost === pubHost) return true;
    }
    return false;
  } catch (err) {
    // new URL() throws TypeError for `null` (a sandboxed page) or a malformed Origin (or PUBLIC_URL)
    if (!(err instanceof TypeError)) throw err;
    ignore(err, 'origin check: unparseable origin is not the app', { origin }, 'debug');
    return false;
  }
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Routes under `/api/` that browsers never call from the app: Google's sign-in callback (a
 * redirect from Google) and Microsoft Graph's inbound-email notifications (server to server).
 */
const ORIGIN_CHECK_EXEMPT = new Set(['/api/auth/google/callback', '/api/email/notifications']);

/**
 * `/api/*` only. A sandboxed page (the preview, or anything it opens) sends `Origin: null`: always
 * refused. Another site's page may not change anything (POST, PUT, PATCH, DELETE). A request
 * without `Origin` (a top-level GET, a server, curl) is allowed. The session cookie stays
 * `SameSite=Lax`, so the GETs under `/api/` change nothing a person would notice.
 */
export function apiOriginGuard(publicUrl: string): MiddlewareHandler {
  return async (c, next) => {
    if (ORIGIN_CHECK_EXEMPT.has(c.req.path)) return next();
    const origin = c.req.header('origin');
    if (origin === undefined || origin === '') return next();
    if (origin.trim().toLowerCase() === 'null') {
      return c.json({ error: 'Requests from a sandboxed page are not accepted.' }, 403);
    }
    if (
      STATE_CHANGING_METHODS.has(c.req.method.toUpperCase()) &&
      !isAppOrigin(origin, { host: c.req.header('host'), forwardedHost: c.req.header('x-forwarded-host') }, publicUrl)
    ) {
      return c.json({ error: 'Requests from another site are not accepted.' }, 403);
    }
    return next();
  };
}
