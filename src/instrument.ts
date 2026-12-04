// Sentry must start before anything else is imported (see the first line of main.ts).
// Off unless SENTRY_DSN is set, so local dev and tests send nothing.
import 'dotenv/config';
import * as Sentry from '@sentry/nestjs';
import { scrubEvent } from './common/sentry-scrub';

const dsn = process.env.SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: !!dsn,
  environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
  // Performance: sample 10% of requests to see slow endpoints without much overhead.
  tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
  // Never send user info, IPs, cookies, headers, query strings or request/response
  // bodies: they can hold customer data, passwords or login tokens.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
  },
  beforeSend: scrubEvent,
});
