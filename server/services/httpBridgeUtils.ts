/**
 * Shared SSRF-safe HTTP utilities for optional external Python AI microservices
 * (MobileNetV3-Small Waste Classifier and OpenCV Evidence Quality Analyzer).
 */

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);

/**
 * Validates and normalizes an AI microservice base URL from environment config.
 * Rejects placeholders, non-HTTP(S) schemes, embedded credentials, and cloud metadata IPs.
 */
export function normalizeServiceBaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^MY_|^YOUR_/i.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || BLOCKED_METADATA_HOSTS.has(hostname)) {
    return null;
  }

  // Strip trailing slash and any query/hash
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

export function isValidServiceBaseUrl(raw: string | undefined): boolean {
  return normalizeServiceBaseUrl(raw) !== null;
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: 'error',
    });
  } finally {
    clearTimeout(timer);
  }
}

export function mimeToExtension(mimeType: string): string {
  switch (mimeType) {
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    default:
      return '.jpg';
  }
}
