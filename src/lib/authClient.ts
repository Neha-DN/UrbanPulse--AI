/**
 * Native backend session helper.
 * Holds optional JWT access token strictly in JS memory (never localStorage or sessionStorage).
 * Persistent browser sessions use the server-issued HttpOnly session cookie via credentials: 'include'.
 */

let inMemoryToken: string | null = null;

export function setInMemoryAuthToken(token: string | null): void {
  inMemoryToken = token && token.trim() ? token.trim() : null;
}

export function getInMemoryAuthToken(): string | null {
  return inMemoryToken;
}

export function clearInMemoryAuthToken(): void {
  inMemoryToken = null;
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (inMemoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  headers.set('X-Requested-With', 'UrbanPulse');
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, {
    ...init,
    headers,
    credentials: 'include',
  });
}
