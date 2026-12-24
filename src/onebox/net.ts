import { OfflineError } from './types';

/**
 * GET JSON from a public, keyless API. Requests go straight from this browser to the service, with
 * no cookies or referrer, and give up after a few seconds.
 */
export async function getJSON<T>(url: string, service: string, timeoutMs = 8000): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new OfflineError(service);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
    });
    // 204 is how some services (Nager.Date) say they have nothing for this request.
    if (res.status === 404 || res.status === 204) throw new NotFoundError();
    if (res.status === 429 || res.status === 503) throw new Error(`${service} is busy right now. Try again in a minute.`);
    if (!res.ok) throw new Error(`${service} answered with an error (${res.status}).`);
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof OfflineError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') throw new Error(`${service} took too long to answer.`, { cause: err });
    if (err instanceof TypeError) throw new Error(`Couldn't reach ${service}.`, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export class NotFoundError extends Error {
  constructor() {
    super('Not found');
  }
}
