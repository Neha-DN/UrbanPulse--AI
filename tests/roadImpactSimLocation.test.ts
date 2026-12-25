import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { haversineMeters } from '../src/lib/roadImpact.ts';
import {
  buildDefaultSimulationConfig,
  createSimulatedRouteAroundLocation,
  CUSTOM_LOCATION_ROUTE_ID,
  generateSyntheticMotionStream,
  runDetectionPipelineOnStream,
  SIMULATED_ROUTES,
} from '../src/lib/roadImpactSimulation.ts';
import { en } from '../src/i18n/locales/en.ts';
import { hi } from '../src/i18n/locales/hi.ts';
import { kn } from '../src/i18n/locales/kn.ts';
import { ml } from '../src/i18n/locales/ml.ts';
import { ta } from '../src/i18n/locales/ta.ts';
import { te } from '../src/i18n/locales/te.ts';

function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flatten(v as Record<string, unknown>, key));
    } else if (typeof v === 'string') {
      out[key] = v;
    }
  }
  return out;
}

function placeholders(str: string): string[] {
  return [...str.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!).sort();
}

describe('Software Simulation current location routing', () => {
  it('builds a valid ~2 km closed loop around arbitrary cities', () => {
    const centers = [
      { name: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
      { name: 'Ballari', lat: 15.1394, lng: 76.9214 },
      { name: 'Tokyo', lat: 35.6762, lng: 139.6503 },
      { name: 'London', lat: 51.5072, lng: -0.1276 },
      { name: 'Tromso', lat: 69.6492, lng: 18.9553 },
    ];

    for (const c of centers) {
      const route = createSimulatedRouteAroundLocation(c);
      assert.equal(route.id, CUSTOM_LOCATION_ROUTE_ID);
      assert.ok(route.waypoints.length >= 6);
      assert.deepEqual(route.waypoints[0], route.waypoints[route.waypoints.length - 1]);

      for (const wp of route.waypoints) {
        assert.ok(wp.lat >= -89.9 && wp.lat <= 89.9, `${c.name} lat out of bounds`);
        assert.ok(wp.lng >= -180 && wp.lng <= 180, `${c.name} lng out of bounds`);
        const dist = haversineMeters(c.lat, c.lng, wp.lat, wp.lng);
        assert.ok(dist <= 1000, `${c.name} waypoint too far from center: ${dist}m`);
      }

      let routeDist = 0;
      for (let i = 1; i < route.waypoints.length; i++) {
        const a = route.waypoints[i - 1]!;
        const b = route.waypoints[i]!;
        routeDist += haversineMeters(a.lat, a.lng, b.lat, b.lng);
      }
      assert.ok(routeDist > 1500 && routeDist < 2600, `${c.name} loop distance unexpected: ${routeDist}m`);
    }
  });

  it('centers synthetic stream and detected impacts around customCenter', () => {
    const center = { lat: 35.6762, lng: 139.6503, accuracyMeters: 12 };
    const cfg = buildDefaultSimulationConfig('MIXED_CONDITIONS', {
      routeId: CUSTOM_LOCATION_ROUTE_ID,
      customCenter: center,
      seed: 4242,
    });

    const stream = generateSyntheticMotionStream(cfg, 1766484000000);
    const result = runDetectionPipelineOnStream(stream, cfg);

    assert.equal(stream.route.id, CUSTOM_LOCATION_ROUTE_ID);
    assert.ok(stream.routePoints.length > 0);
    assert.ok(result.distanceMeters > 1500 && result.distanceMeters < 2600, `Unexpected interpolated route distance: ${result.distanceMeters}m`);
    assert.ok(result.detectedImpacts.length > 0);

    for (const pt of stream.routePoints) {
      assert.ok(haversineMeters(center.lat, center.lng, pt.lat, pt.lng) <= 1000);
    }
    for (const imp of result.detectedImpacts) {
      assert.ok(haversineMeters(center.lat, center.lng, imp.latitude, imp.longitude) <= 1000);
    }
  });

  it('falls back cleanly to default preset route when customCenter is missing', () => {
    const cfg = buildDefaultSimulationConfig('MIXED_CONDITIONS', {
      routeId: CUSTOM_LOCATION_ROUTE_ID,
      customCenter: null,
    });
    const stream = generateSyntheticMotionStream(cfg, 1766484000000);
    assert.equal(stream.route.id, SIMULATED_ROUTES[0]!.id);
  });

  it('maintains 6-locale parity and matching placeholders for all translation keys', () => {
    const enFlat = flatten(en as unknown as Record<string, unknown>);
    const locales: Record<string, Record<string, string>> = {
      kn: flatten(kn as unknown as Record<string, unknown>),
      hi: flatten(hi as unknown as Record<string, unknown>),
      te: flatten(te as unknown as Record<string, unknown>),
      ta: flatten(ta as unknown as Record<string, unknown>),
      ml: flatten(ml as unknown as Record<string, unknown>),
    };

    const enKeys = Object.keys(enFlat);
    for (const [code, flat] of Object.entries(locales)) {
      const missing = enKeys.filter((k) => !(k in flat));
      const extra = Object.keys(flat).filter((k) => !(k in enFlat));
      const phMismatch = enKeys.filter(
        (k) => k in flat && JSON.stringify(placeholders(enFlat[k]!)) !== JSON.stringify(placeholders(flat[k]!))
      );
      assert.deepEqual(missing, [], `${code} missing keys`);
      assert.deepEqual(extra, [], `${code} extra keys`);
      assert.deepEqual(phMismatch, [], `${code} placeholder mismatch`);
    }
  });
});
