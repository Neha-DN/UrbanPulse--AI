import { Router } from 'express';
import { createRateLimiter } from '../middleware/rateLimit.ts';

const router = Router();

const locationProxyLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'location_proxy',
  message: 'Too many location requests. Please wait a moment and try again.',
});

export interface CityViewResult {
  city: string | null;
  state: string | null;
  country: string | null;
  displayName: string | null;
  imageUrl: string | null;
  imageTitle: string | null;
  attribution: string | null;
  sourceUrl: string | null;
  source: 'WIKIPEDIA' | 'WIKIMEDIA_COMMONS' | 'NONE';
}

export interface GlobalCitySearchResult {
  city: string;
  state: string | null;
  country: string;
  displayName: string;
  lat: number;
  lng: number;
  type: string | null;
}

interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

const CITY_CACHE = new Map<string, CacheEntry<CityViewResult>>();
const CITY_PHOTO_CACHE = new Map<string, CacheEntry<CityViewResult>>();
const CITY_SEARCH_CACHE = new Map<string, CacheEntry<GlobalCitySearchResult[]>>();
const INFLIGHT_CITY_PHOTOS = new Map<string, Promise<CityPhotoResult>>();
const CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

const USER_AGENT = 'UrbanPulseAI/1.0 (+https://urbanpulse.local; civic-smart-city-selector)';

interface CityPhotoResult {
  imageUrl: string | null;
  imageTitle: string | null;
  attribution: string | null;
  sourceUrl: string | null;
  source: CityViewResult['source'];
}

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(2)},${lng.toFixed(2)}`;
}

function photoCacheKey(city: string, state: string | null, country: string | null): string {
  return `${city.trim().toLowerCase()}|${(state ?? '').trim().toLowerCase()}|${(country ?? '').trim().toLowerCase()}`;
}

function setBoundedCache<T>(map: Map<string, T>, key: string, value: T, max = CACHE_MAX_ENTRIES): void {
  if (map.size >= max) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

async function fetchJsonWithStatus<T>(
  url: string,
  timeoutMs = 6000
): Promise<{ data: T | null; status: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return { data: null, status: res.status };
    return { data: (await res.json()) as T, status: res.status };
  } catch {
    return { data: null, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 6000): Promise<T | null> {
  const { data } = await fetchJsonWithStatus<T>(url, timeoutMs);
  return data;
}

export function isLikelyGoodCityPhotoUrl(url: string, width?: number, height?: number): boolean {
  if (!url.startsWith('https://')) return false;
  const lower = url.toLowerCase();
  if (
    /\.(svg|gif|pdf|tiff?)(\?|$)/.test(lower) ||
    /(?:^|[\s_./-])(flag_of|coat_of_arms|seal_of|emblem|logo|locator|districts|montage|collage|banner|icon|diagram|chart|stamp|coin|plaque|poster|map)(?:$|[\s_./-])/.test(
      lower
    )
  ) {
    return false;
  }
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    if (width < 600) return false;
    const ratio = width / height;
    if (ratio < 1.15 || ratio > 3.2) return false;
  }
  return true;
}

export function scoreCommonsCandidate(
  title: string,
  city: string,
  width?: number,
  height?: number
): number {
  let score = 0;
  const normTitle = title.toLowerCase();
  const normCity = city.trim().toLowerCase();

  // Strong reward if the actual filename mentions the city name
  if (normCity && normTitle.includes(normCity)) score += 30;
  // Reward urban landscape keywords
  if (/\b(skyline|cityscape|panorama|aerial|downtown|night|sunset|dusk|harbor|harbour|bridge|tower|view|cbd|boulevard|waterfront)\b/.test(normTitle)) {
    score += 20;
  }
  // Penalize interior/non-cityscape shots
  if (/\b(interior|museum|station_sign|train|bus|food|statue|portrait|grave|cemetery|painting|sketch|drawing|old|18\d\d|19[0-7]\d|census|population|election)\b/.test(normTitle)) {
    score -= 25;
  }

  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    const ratio = width / height;
    if (ratio >= 1.35 && ratio <= 2.1) score += 15;
    else if (ratio >= 1.2 && ratio <= 2.4) score += 8;
    if (width >= 1600) score += 12;
    else if (width >= 1000) score += 6;
  }

  return score;
}

export function formatCityDisplayName(city: string | null, country: string | null): string | null {
  const parts = [city?.trim(), country?.trim()].filter((p): p is string => Boolean(p));
  return parts.length > 0 ? parts.join(', ') : null;
}

interface NominatimReverseResponse {
  display_name?: string;
  address?: {
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    suburb?: string;
    city_district?: string;
    state_district?: string;
    county?: string;
    state?: string;
    country?: string;
  };
}

interface WikiSummaryResponse {
  title?: string;
  originalimage?: { source?: string; width?: number; height?: number };
  thumbnail?: { source?: string; width?: number; height?: number };
  content_urls?: { desktop?: { page?: string } };
}

interface CommonsQueryResponse {
  query?: {
    pages?: Record<
      string,
      {
        title?: string;
        imageinfo?: Array<{
          url?: string;
          thumburl?: string;
          width?: number;
          height?: number;
          descriptionurl?: string;
          extmetadata?: {
            Artist?: { value?: string };
          };
        }>;
      }
    >;
  };
}

function stripHtmlTags(input: string | undefined): string | null {
  if (!input) return null;
  const cleaned = input.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 80) : null;
}

async function findCityPhotoUncached(
  city: string,
  state: string | null,
  country: string | null
): Promise<CityPhotoResult> {
  const empty: CityPhotoResult = {
    imageUrl: null,
    imageTitle: null,
    attribution: null,
    sourceUrl: null,
    source: 'NONE',
  };

  // 1. Try Wikipedia REST summary first (single fast CDN-cached request with real city lead photos)
  const wikiTitle = city.trim().replace(/\s+/g, '_');
  const primarySummary = await fetchJsonWithStatus<WikiSummaryResponse>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`,
    5000
  );
  if (primarySummary.status === 429) {
    return empty;
  }

  const pickWikiPhoto = (summary: WikiSummaryResponse | null): CityPhotoResult | null => {
    if (!summary) return null;
    const orig = summary.originalimage;
    const thumb = summary.thumbnail;
    if (orig?.source && isLikelyGoodCityPhotoUrl(orig.source, orig.width, orig.height)) {
      return {
        imageUrl: orig.source,
        imageTitle: summary.title ?? city,
        attribution: 'Photo via Wikipedia',
        sourceUrl: summary.content_urls?.desktop?.page ?? null,
        source: 'WIKIPEDIA',
      };
    }
    if (thumb?.source && isLikelyGoodCityPhotoUrl(thumb.source, thumb.width, thumb.height)) {
      return {
        imageUrl: thumb.source,
        imageTitle: summary.title ?? city,
        attribution: 'Photo via Wikipedia',
        sourceUrl: summary.content_urls?.desktop?.page ?? null,
        source: 'WIKIPEDIA',
      };
    }
    return null;
  };

  const wikiHit = pickWikiPhoto(primarySummary.data);
  if (wikiHit) return wikiHit;

  // 2. If Wikipedia lead image was missing, a flag/map, or portrait, query Wikimedia Commons skyline search
  const searchTerms = Array.from(
    new Set([
      `${city} skyline`,
      country ? `${city} ${country}` : state ? `${city} ${state}` : city,
    ])
  );

  for (const term of searchTerms) {
    const commonsUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6` +
      `&gsrlimit=12&gsrsearch=${encodeURIComponent(term)}` +
      `&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1600&format=json`;
    const { data, status } = await fetchJsonWithStatus<CommonsQueryResponse>(commonsUrl, 5500);
    if (status === 429) return empty;
    const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
    const ranked: Array<{
      score: number;
      imageUrl: string;
      imageTitle: string;
      attribution: string;
      sourceUrl: string | null;
    }> = [];

    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const candidateUrl = info.thumburl || info.url || '';
      const rawTitle = page.title?.replace(/^File:/i, '').replace(/\.[^.]+$/, '') ?? city;
      if (!isLikelyGoodCityPhotoUrl(candidateUrl, info.width, info.height)) continue;
      if (!isLikelyGoodCityPhotoUrl(rawTitle.startsWith('https://') ? rawTitle : `https://commons.wikimedia.org/${rawTitle}`)) {
        continue;
      }
      const artist = stripHtmlTags(info.extmetadata?.Artist?.value);
      ranked.push({
        score: scoreCommonsCandidate(rawTitle, city, info.width, info.height),
        imageUrl: candidateUrl,
        imageTitle: rawTitle,
        attribution: artist ? `Photo: ${artist} via Wikimedia Commons` : 'Wikimedia Commons',
        sourceUrl: info.descriptionurl ?? null,
      });
    }

    if (ranked.length > 0) {
      ranked.sort((a, b) => b.score - a.score);
      const best = ranked[0];
      if (best.score >= 10) {
        return {
          imageUrl: best.imageUrl,
          imageTitle: best.imageTitle,
          attribution: best.attribution,
          sourceUrl: best.sourceUrl,
          source: 'WIKIMEDIA_COMMONS',
        };
      }
    }
  }

  return empty;
}

async function findCityPhoto(
  city: string,
  state: string | null,
  country: string | null
): Promise<CityPhotoResult> {
  const key = photoCacheKey(city, state, country);
  const existing = INFLIGHT_CITY_PHOTOS.get(key);
  if (existing) return existing;
  const promise = findCityPhotoUncached(city, state, country).finally(() => {
    INFLIGHT_CITY_PHOTOS.delete(key);
  });
  INFLIGHT_CITY_PHOTOS.set(key, promise);
  return promise;
}

/**
 * Reverse-geocodes user coordinates via OpenStreetMap Nominatim and returns a real
 * city photograph from Wikimedia Commons / Wikipedia when available.
 * Never fabricates a city name or pretends geocoding succeeded.
 */
router.get('/city-view', locationProxyLimiter, async (req, res) => {
  const latRaw = req.query['lat'];
  const lngRaw = req.query['lng'];
  const lat = Number(latRaw);
  const lng = Number(lngRaw);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    res.status(400).json({
      error: 'INVALID_COORDINATES',
      message: 'Provide valid numeric lat (-90..90) and lng (-180..180) query parameters.',
    });
    return;
  }

  const key = cacheKey(lat, lng);
  const cached = CITY_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.data);
    return;
  }

  const nominatimUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&lat=${encodeURIComponent(
    String(lat)
  )}&lon=${encodeURIComponent(String(lng))}&accept-language=en`;

  const geo = await fetchJsonWithTimeout<NominatimReverseResponse>(nominatimUrl, 6000);
  if (!geo?.address) {
    res.status(503).json({
      error: 'GEOCODE_UNAVAILABLE',
      message: 'Reverse geocoding service did not respond. Showing the default smart-city background.',
      city: null,
      imageUrl: null,
      source: 'NONE',
    });
    return;
  }

  const addr = geo.address;
  const city =
    addr.city ||
    addr.town ||
    addr.municipality ||
    addr.state_district ||
    addr.county ||
    addr.village ||
    addr.suburb ||
    null;
  const state = addr.state || null;
  const country = addr.country || null;
  const displayName = formatCityDisplayName(city, country);

  const photo = city
    ? await findCityPhoto(city, state, country)
    : {
        imageUrl: null,
        imageTitle: null,
        attribution: null,
        sourceUrl: null,
        source: 'NONE' as const,
      };

  const result: CityViewResult = {
    city,
    state,
    country,
    displayName,
    ...photo,
  };

  setBoundedCache(CITY_CACHE, key, { expiresAt: Date.now() + CACHE_TTL_MS, data: result });
  res.json(result);
});

/**
 * Fetches a real, verified urban photograph for a selected worldwide city via
 * Wikimedia Commons (ranked by skyline relevance & aspect ratio) with Wikipedia fallback.
 * Never fabricates or substitutes an unrelated city photo.
 */
router.get('/city-photo', locationProxyLimiter, async (req, res) => {
  const city = typeof req.query['city'] === 'string' ? req.query['city'].trim() : '';
  const state =
    typeof req.query['state'] === 'string' && req.query['state'].trim()
      ? req.query['state'].trim().slice(0, 100)
      : null;
  const country =
    typeof req.query['country'] === 'string' && req.query['country'].trim()
      ? req.query['country'].trim().slice(0, 100)
      : null;

  if (city.length < 2 || city.length > 100) {
    res.status(400).json({
      error: 'INVALID_CITY',
      message: 'Provide a valid city name (2-100 characters).',
    });
    return;
  }

  const key = photoCacheKey(city, state, country);
  const cached = CITY_PHOTO_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.data);
    return;
  }

  const photo = await findCityPhoto(city, state, country);
  const result: CityViewResult = {
    city,
    state,
    country,
    displayName: formatCityDisplayName(city, country),
    ...photo,
  };

  // Cache positive hits for 30 minutes; avoid sticky negative caching on transient upstream issues
  if (photo.imageUrl) {
    setBoundedCache(CITY_PHOTO_CACHE, key, { expiresAt: Date.now() + CACHE_TTL_MS, data: result });
  }
  res.json(result);
});

export interface NominatimSearchItem {
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  type?: string;
  addresstype?: string;
  class?: string;
  category?: string;
  address?: {
    road?: string;
    neighbourhood?: string;
    suburb?: string;
    city_district?: string;
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    state_district?: string;
    county?: string;
    province?: string;
    state?: string;
    country?: string;
  };
}

const CITY_TYPES = new Set([
  'city',
  'town',
  'village',
  'municipality',
  'administrative',
  'suburb',
  'city_district',
  'district',
  'county',
  'province',
  'region',
  'state',
  'island',
  'archipelago',
  'quarter',
  'borough',
]);

export function extractCitySearchResults(raw: NominatimSearchItem[]): GlobalCitySearchResult[] {
  const results: GlobalCitySearchResult[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    const lat = Number(item.lat);
    const lng = Number(item.lon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      continue;
    }

    const kind = (item.addresstype ?? item.type ?? '').toLowerCase();
    const itemType = (item.type ?? '').toLowerCase();
    const cls = (item.category ?? item.class ?? '').toLowerCase();
    const isPlace =
      cls === 'place' ||
      cls === 'boundary' ||
      CITY_TYPES.has(kind) ||
      CITY_TYPES.has(itemType);
    if (!isPlace) continue;

    const addr = item.address;
    const country = addr?.country?.trim() || null;
    if (!country) continue;

    const city = (
      addr?.city ||
      addr?.town ||
      addr?.municipality ||
      addr?.village ||
      addr?.state_district ||
      item.name ||
      addr?.province ||
      addr?.county ||
      addr?.state ||
      ''
    ).trim();
    if (!city) continue;

    const stateRaw = addr?.state?.trim() || addr?.province?.trim() || null;
    const state = stateRaw && stateRaw.toLowerCase() !== city.toLowerCase() ? stateRaw : null;

    const dedupeKey = `${city.toLowerCase()}|${country.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    results.push({
      city,
      state,
      country,
      displayName: formatCityDisplayName(city, country) ?? city,
      lat: Math.round(lat * 1e4) / 1e4,
      lng: Math.round(lng * 1e4) / 1e4,
      type: item.addresstype ?? item.type ?? null,
    });

    if (results.length >= 8) break;
  }

  return results;
}

/**
 * Global city/country search proxy via OpenStreetMap Nominatim.
 * Returns deduplicated real cities worldwide with city, state, country, and coordinates.
 */
router.get('/city-search', locationProxyLimiter, async (req, res) => {
  const rawQuery = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
  if (rawQuery.length < 2 || rawQuery.length > 120) {
    res.status(400).json({
      error: 'INVALID_QUERY',
      message: 'Enter at least 2 characters to search for a city or country.',
    });
    return;
  }

  const key = rawQuery.toLowerCase();
  const cached = CITY_SEARCH_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.json({ query: rawQuery, results: cached.data });
    return;
  }

  const url =
    `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=10` +
    `&accept-language=en&q=${encodeURIComponent(rawQuery)}`;

  const raw = await fetchJsonWithTimeout<NominatimSearchItem[]>(url, 6000);
  if (!Array.isArray(raw)) {
    res.status(503).json({
      error: 'GEOCODE_UNAVAILABLE',
      message: 'Global city search service is temporarily unavailable. Please retry shortly.',
    });
    return;
  }

  const results = extractCitySearchResults(raw);

  setBoundedCache(CITY_SEARCH_CACHE, key, {
    expiresAt: Date.now() + 10 * 60 * 1000,
    data: results,
  });

  res.json({ query: rawQuery, results });
});

interface AddressSearchResult {
  lat: number;
  lng: number;
  displayName: string;
  wardOrSuburb: string | null;
  city: string | null;
  type: string | null;
}

interface SearchCacheEntry {
  expiresAt: number;
  results: AddressSearchResult[];
}

interface ReverseAddressResult {
  displayName: string | null;
  road: string | null;
  wardOrSuburb: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
}

interface ReverseCacheEntry {
  expiresAt: number;
  data: ReverseAddressResult;
}

const SEARCH_CACHE = new Map<string, SearchCacheEntry>();
const REVERSE_CACHE = new Map<string, ReverseCacheEntry>();
const GEO_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Forward address / landmark search proxy via OpenStreetMap Nominatim.
 * Returns up to 5 real matches with coordinates; never fabricates fallback coordinates.
 */
router.get('/search', locationProxyLimiter, async (req, res) => {
  const rawQuery = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
  if (rawQuery.length < 3 || rawQuery.length > 200) {
    res.status(400).json({
      error: 'INVALID_QUERY',
      message: 'Enter at least 3 characters to search for an address or landmark.',
    });
    return;
  }

  const key = rawQuery.toLowerCase();
  const cached = SEARCH_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.json({ query: rawQuery, results: cached.results });
    return;
  }

  const url =
    `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5` +
    `&accept-language=en&q=${encodeURIComponent(rawQuery)}`;

  const raw = await fetchJsonWithTimeout<NominatimSearchItem[]>(url, 6000);
  if (!Array.isArray(raw)) {
    res.status(503).json({
      error: 'GEOCODE_UNAVAILABLE',
      message: 'Address search service is temporarily unavailable. You can click or drag directly on the map instead.',
    });
    return;
  }

  const results: AddressSearchResult[] = [];
  for (const item of raw) {
    const lat = Number(item.lat);
    const lng = Number(item.lon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180 ||
      !item.display_name
    ) {
      continue;
    }
    const addr = item.address;
    const city =
      addr?.city ||
      addr?.town ||
      addr?.municipality ||
      addr?.state_district ||
      addr?.county ||
      addr?.village ||
      null;
    const wardOrSuburb = addr?.suburb || addr?.neighbourhood || addr?.city_district || null;
    results.push({
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      displayName: item.display_name,
      wardOrSuburb,
      city,
      type: item.type ?? null,
    });
  }

  setBoundedCache(SEARCH_CACHE, key, {
    expiresAt: Date.now() + GEO_CACHE_TTL_MS,
    results,
  });

  res.json({ query: rawQuery, results });
});

/**
 * Lightweight street-level reverse geocoding proxy via OpenStreetMap Nominatim.
 * Populates readable address text for exact GPS or manually picked coordinates without moving them.
 */
router.get('/reverse', locationProxyLimiter, async (req, res) => {
  const latRaw = req.query['lat'];
  const lngRaw = req.query['lng'];
  const lat = Number(latRaw);
  const lng = Number(lngRaw);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    res.status(400).json({
      error: 'INVALID_COORDINATES',
      message: 'Provide valid numeric lat (-90..90) and lng (-180..180) query parameters.',
    });
    return;
  }

  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = REVERSE_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.data);
    return;
  }

  const nominatimUrl =
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1` +
    `&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}&accept-language=en`;

  const geo = await fetchJsonWithTimeout<
    NominatimReverseResponse & { address?: NominatimSearchItem['address'] }
  >(nominatimUrl, 6000);

  if (!geo) {
    res.status(503).json({
      error: 'GEOCODE_UNAVAILABLE',
      message: 'Reverse geocoding service did not respond. Your exact coordinates remain unchanged.',
    });
    return;
  }

  const addr = geo.address;
  const result: ReverseAddressResult = {
    displayName: geo.display_name ?? null,
    road: addr?.road ?? null,
    wardOrSuburb: addr?.suburb || addr?.neighbourhood || addr?.city_district || null,
    city:
      addr?.city ||
      addr?.town ||
      addr?.municipality ||
      addr?.state_district ||
      addr?.county ||
      addr?.village ||
      null,
    state: addr?.state ?? null,
    country: addr?.country ?? null,
  };

  setBoundedCache(REVERSE_CACHE, key, {
    expiresAt: Date.now() + GEO_CACHE_TTL_MS,
    data: result,
  });

  res.json(result);
});

export default router;
