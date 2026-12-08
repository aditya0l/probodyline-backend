import type { ErrorEvent } from '@sentry/nestjs';

const SENSITIVE_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

/**
 * Last stop before an event leaves the server: drop request bodies, cookies,
 * auth headers and query strings (they can hold customer data or tokens),
 * and skip errors that are expected business rules, not bugs.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent | null {
  const text = [event.message, ...(event.exception?.values ?? []).map((v) => v.value)].join(' ');
  if (text.includes('PRODUCT_DORMANT:')) return null; // dormant product refused stock: expected, shown to the user

  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.headers) {
      for (const h of Object.keys(event.request.headers)) {
        if (SENSITIVE_HEADERS.includes(h.toLowerCase())) delete event.request.headers[h];
      }
    }
    if (event.request.url) event.request.url = event.request.url.split('?')[0];
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
  return event;
}
