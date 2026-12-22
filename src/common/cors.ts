import type { NextFunction, Request, Response } from 'express';

/**
 * Websites allowed to call the API from a browser: the dashboard on Vercel and
 * its own preview deployments, local development, and anything listed in
 * FRONTEND_URL (comma-separated). Requests with no Origin header (server
 * calls, curl, mobile apps, the share proxy) are unaffected.
 */
const ALLOWED_PATTERNS = [
  /^https:\/\/probodyline-dashboard\.vercel\.app$/,
  /^https:\/\/probodyline-dashboard-[a-z0-9-]+-aditya-jaifs-projects\.vercel\.app$/,
  /^http:\/\/localhost:(3000|3001)$/,
];

export function isAllowedOrigin(origin: string | undefined | null): boolean {
  if (!origin) return true;
  const extra = (process.env.FRONTEND_URL ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return extra.includes(origin) || ALLOWED_PATTERNS.some((re) => re.test(origin));
}

/**
 * Stop browser requests from other websites before they reach the app, with a
 * plain 403 (previously they raised an error that became a 500 in Sentry).
 */
export function rejectDisallowedOrigin(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    res.status(403).json({ success: false, statusCode: 403, message: 'Origin not allowed' });
    return;
  }
  next();
}
