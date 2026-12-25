import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isLikelyGoodCityPhotoUrl,
  scoreCommonsCandidate,
  formatCityDisplayName,
  extractCitySearchResults,
} from '../server/routes/location.ts';
import { en } from '../src/i18n/locales/en.ts';
import { kn } from '../src/i18n/locales/kn.ts';
import { hi } from '../src/i18n/locales/hi.ts';
import { te } from '../src/i18n/locales/te.ts';
import { ta } from '../src/i18n/locales/ta.ts';
import { ml } from '../src/i18n/locales/ml.ts';

const REQUIRED_FEATURED_CITIES = [
  'Bengaluru',
  'Ballari',
  'Tokyo',
  'London',
  'New York',
  'Dubai',
  'Singapore',
  'Paris',
  'Seoul',
  'Mumbai',
];

const REQUIRED_EXPLORER_KEYS = [
  'title',
  'subtitle',
  'useCurrentLocation',
  'returnToCurrent',
  'exploreButton',
  'searchPlaceholder',
  'minCharsHint',
  'searchResultsLabel',
  'noResults',
  'searchError',
  'featuredLabel',
  'privacyNote',
  'resetDefault',
  'resetShort',
  'loadingPhoto',
  'photoFallbackNotice',
] as const;

describe('Global City Background Selector — Photo Quality Filter', () => {
  it('accepts high-res landscape HTTPS Wikimedia city photographs', () => {
    assert.equal(
      isLikelyGoodCityPhotoUrl(
        'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Tokyo_Skyline_Night.jpg/1600px-Tokyo_Skyline_Night.jpg',
        1600,
        900
      ),
      true
    );
    assert.equal(
      isLikelyGoodCityPhotoUrl(
        'https://upload.wikimedia.org/wikipedia/commons/b/bc/Bengaluru_Silicon_Valley_View.jpg',
        1920,
        1080
      ),
      true
    );
  });

  it('rejects non-HTTPS URLs, vector/map/flag/logo assets, tiny images, and portraits', () => {
    assert.equal(isLikelyGoodCityPhotoUrl('http://example.com/city.jpg', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Tokyo.svg', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Tokyo.gif', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/City.pdf', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Tokyo.tif', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Flag_of_Japan.png', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/London_Map.jpg', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Paris_logo.png', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Dubai_montage.jpg', 1600, 900), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Small_City.jpg', 400, 250), false);
    assert.equal(isLikelyGoodCityPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Tall_Tower.jpg', 800, 1200), false);
  });
});

describe('Global City Background Selector — Commons Candidate Ranking', () => {
  it('ranks city skyline high-res landscape above generic interior or portrait photos', () => {
    const good = scoreCommonsCandidate('Tokyo skyline at night panorama', 'Tokyo', 1920, 1080);
    const medium = scoreCommonsCandidate('Street in central Tokyo', 'Tokyo', 1200, 800);
    const bad = scoreCommonsCandidate('Museum interior statue 1920', 'Paris', 800, 600);

    assert.ok(good > medium, `Expected skyline (${good}) > generic (${medium})`);
    assert.ok(good >= 10, `Expected good score >= 10, got ${good}`);
    assert.ok(bad < 10, `Expected interior/historical score < 10, got ${bad}`);
  });
});

describe('Global City Background Selector — Display Name Formatting', () => {
  it('always displays City, Country when both are present', () => {
    assert.equal(formatCityDisplayName('Bengaluru', 'India'), 'Bengaluru, India');
    assert.equal(formatCityDisplayName('Tokyo', 'Japan'), 'Tokyo, Japan');
    assert.equal(formatCityDisplayName('New York', 'United States'), 'New York, United States');
  });

  it('handles missing city or country gracefully', () => {
    assert.equal(formatCityDisplayName('Ballari', null), 'Ballari');
    assert.equal(formatCityDisplayName(null, 'France'), 'France');
    assert.equal(formatCityDisplayName('  ', ''), null);
  });
});

describe('Global City Background Selector — Nominatim jsonv2 Search Parser', () => {
  it('accepts province/boundary results like Tokyo, deduplicates, and filters out non-places', () => {
    const results = extractCitySearchResults([
      {
        lat: '35.6768601',
        lon: '139.7638947',
        category: 'boundary',
        type: 'administrative',
        addresstype: 'province',
        name: 'Tokyo',
        address: { province: 'Tokyo', country: 'Japan' },
      },
      {
        lat: '35.6895',
        lon: '139.6917',
        category: 'place',
        type: 'city',
        addresstype: 'city',
        name: 'Tokyo',
        address: { city: 'Tokyo', country: 'Japan' },
      },
      {
        lat: '48.8589',
        lon: '2.3522',
        category: 'amenity',
        type: 'restaurant',
        addresstype: 'amenity',
        name: 'Cafe Paris',
        address: { road: 'Rue de Paris', country: 'France' },
      },
      {
        lat: '48.8534951',
        lon: '2.3483915',
        category: 'boundary',
        type: 'administrative',
        addresstype: 'city',
        name: 'Paris',
        address: { city: 'Paris', state: 'Île-de-France', country: 'France' },
      },
    ]);

    assert.equal(results.length, 2);
    assert.equal(results[0].displayName, 'Tokyo, Japan');
    assert.equal(results[0].state, null);
    assert.equal(results[1].displayName, 'Paris, France');
    assert.equal(results[1].state, 'Île-de-France');
  });
});

describe('Global City Background Selector — Featured List & Privacy Guards', () => {
  it('includes all 10 required global featured cities without hardcoded image URLs', () => {
    const explorerSource = fs.readFileSync(
      path.resolve('src/components/CityBackgroundExplorer.tsx'),
      'utf8'
    );
    for (const city of REQUIRED_FEATURED_CITIES) {
      assert.ok(
        explorerSource.includes(`city: '${city}'`) || explorerSource.includes(`city: "${city}"`),
        `Missing featured city: ${city}`
      );
    }
    assert.equal(
      /https?:\/\/(images\.unsplash|upload\.wikimedia|i\.imgur)/.test(explorerSource),
      false,
      'Featured city list must not hardcode external photo URLs'
    );
  });

  it('never auto-requests GPS on mount or stores precise coordinates in localStorage', () => {
    const landingSource = fs.readFileSync(path.resolve('src/pages/LandingPage.tsx'), 'utf8');
    assert.equal(
      landingSource.includes('navigator.permissions.query'),
      false,
      'LandingPage must not auto-probe/request geolocation permissions on mount'
    );
    assert.equal(
      /localStorage\.setItem\([^)]*(lat|lng|coords|location)/i.test(landingSource),
      false,
      'LandingPage must not persist GPS coordinates in localStorage'
    );
  });
});

describe('Global City Background Selector — 6-Language Localization', () => {
  const locales = [
    ['en', en],
    ['kn', kn],
    ['hi', hi],
    ['te', te],
    ['ta', ta],
    ['ml', ml],
  ] as const;

  it('defines all 16 landing.cityExplorer keys non-empty across all 6 languages', () => {
    const enBlock = en.landing.cityExplorer as Record<string, string>;
    for (const [code, locale] of locales) {
      const block = locale.landing.cityExplorer as Record<string, string> | undefined;
      assert.ok(block, `Missing landing.cityExplorer in ${code}`);
      for (const key of REQUIRED_EXPLORER_KEYS) {
        const value: string | undefined = block?.[key];
        assert.equal(typeof value, 'string', `Missing ${code}.landing.cityExplorer.${key}`);
        assert.ok(typeof value === 'string' && value.trim().length > 0, `Empty ${code}.landing.cityExplorer.${key}`);
        if (key === 'noResults') {
          assert.ok(
            value.includes('{{query}}'),
            `Missing {{query}} placeholder in ${code}.landing.cityExplorer.noResults`
          );
        }
        if (code !== 'en') {
          assert.notEqual(
            value,
            enBlock[key],
            `Untranslated English string for ${code}.landing.cityExplorer.${key}`
          );
        }
      }
    }
  });
});
