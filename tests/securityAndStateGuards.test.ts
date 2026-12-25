import assert from 'node:assert/strict';
import test from 'node:test';
import { detectImageMimeFromBytes } from '../server/services/civicImageAnalyzer.ts';
import {
  canAcceptRideImpacts,
  canAssignComplaint,
  canTransitionRideStatus,
  canVerifyComplaint,
  canWorkerStartTask,
  canWorkerSubmitResolution,
  getPgErrorCode,
  isSafeUploadStorageKey,
  isValidPositiveIntId,
  parseOptionalWeightKg,
} from '../server/services/workflowGuards.ts';

test('isValidPositiveIntId rejects invalid identifiers and accepts positive integers', () => {
  assert.equal(isValidPositiveIntId(1), true);
  assert.equal(isValidPositiveIntId(420), true);
  assert.equal(isValidPositiveIntId(0), false);
  assert.equal(isValidPositiveIntId(-5), false);
  assert.equal(isValidPositiveIntId(3.14), false);
  assert.equal(isValidPositiveIntId(Number.NaN), false);
  assert.equal(isValidPositiveIntId(Number.POSITIVE_INFINITY), false);
  assert.equal(isValidPositiveIntId('12'), false);
});

test('isSafeUploadStorageKey blocks path traversal and non-image extensions', () => {
  assert.equal(isSafeUploadStorageKey('550e8400-e29b-41d4-a716-446655440000.jpg'), true);
  assert.equal(isSafeUploadStorageKey('550e8400-e29b-41d4-a716-446655440000.PNG'), true);
  assert.equal(isSafeUploadStorageKey('550e8400-e29b-41d4-a716-446655440000.webp'), true);
  assert.equal(isSafeUploadStorageKey('../secret.jpg'), false);
  assert.equal(isSafeUploadStorageKey('folder/file.jpg'), false);
  assert.equal(isSafeUploadStorageKey('550e8400.svg'), false);
  assert.equal(isSafeUploadStorageKey('550e8400.jpg.php'), false);
  assert.equal(isSafeUploadStorageKey('payload.html'), false);
});

test('detectImageMimeFromBytes verifies JPEG, PNG, and WebP magic bytes and rejects spoofed files', () => {
  assert.equal(
    detectImageMimeFromBytes(
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
    ),
    'image/jpeg'
  );
  assert.equal(
    detectImageMimeFromBytes(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    ),
    'image/png'
  );
  assert.equal(
    detectImageMimeFromBytes(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'binary')),
    'image/webp'
  );
  assert.equal(detectImageMimeFromBytes(Buffer.from([0xff, 0xd8, 0xff])), null);
  assert.equal(detectImageMimeFromBytes(Buffer.from('<script>alert(1)</script>')), null);
  assert.equal(detectImageMimeFromBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(detectImageMimeFromBytes(Buffer.alloc(0)), null);
});

test('Road Impact ride lifecycle transitions enforce terminal states cleanly', () => {
  assert.equal(canTransitionRideStatus('ACTIVE', 'PAUSED'), true);
  assert.equal(canTransitionRideStatus('PAUSED', 'ACTIVE'), true);
  assert.equal(canTransitionRideStatus('ACTIVE', 'COMPLETED'), true);
  assert.equal(canTransitionRideStatus('PAUSED', 'COMPLETED'), true);
  assert.equal(canTransitionRideStatus('ACTIVE', 'INTERRUPTED'), true);
  assert.equal(canTransitionRideStatus('PAUSED', 'INTERRUPTED'), true);

  // Terminal states cannot be reopened
  assert.equal(canTransitionRideStatus('COMPLETED', 'ACTIVE'), false);
  assert.equal(canTransitionRideStatus('COMPLETED', 'PAUSED'), false);
  assert.equal(canTransitionRideStatus('INTERRUPTED', 'ACTIVE'), false);
  assert.equal(canTransitionRideStatus('INTERRUPTED', 'PAUSED'), false);

  // Impact upload allowed while active, paused, or recovering an interrupted ride; blocked once completed
  assert.equal(canAcceptRideImpacts('ACTIVE'), true);
  assert.equal(canAcceptRideImpacts('PAUSED'), true);
  assert.equal(canAcceptRideImpacts('INTERRUPTED'), true);
  assert.equal(canAcceptRideImpacts('COMPLETED'), false);
});

test('Worker and admin complaint state-machine guards block illegal transitions', () => {
  assert.equal(canWorkerStartTask('ASSIGNED'), true);
  assert.equal(canWorkerStartTask('IN_PROGRESS'), true);
  assert.equal(canWorkerStartTask('AWAITING_VERIFICATION'), false);
  assert.equal(canWorkerStartTask('RESOLVED'), false);
  assert.equal(canWorkerStartTask('CLOSED'), false);
  assert.equal(canWorkerStartTask('REJECTED'), false);

  assert.equal(canWorkerSubmitResolution('ASSIGNED'), true);
  assert.equal(canWorkerSubmitResolution('IN_PROGRESS'), true);
  assert.equal(canWorkerSubmitResolution('AWAITING_VERIFICATION'), true);
  assert.equal(canWorkerSubmitResolution('RESOLVED'), false);
  assert.equal(canWorkerSubmitResolution('CLOSED'), false);
  assert.equal(canWorkerSubmitResolution('REJECTED'), false);

  assert.equal(canAssignComplaint('AWAITING_ASSIGNMENT'), true);
  assert.equal(canAssignComplaint('VERIFIED'), true);
  assert.equal(canAssignComplaint('CLOSED'), false);
  assert.equal(canAssignComplaint('REJECTED'), false);

  assert.equal(canVerifyComplaint('AWAITING_VERIFICATION'), true);
  assert.equal(canVerifyComplaint('RESOLVED'), true);
  assert.equal(canVerifyComplaint('CLOSED'), false);
  assert.equal(canVerifyComplaint('REJECTED'), false);
});

test('parseOptionalWeightKg accepts valid weights and rejects negative, NaN, or extreme values', () => {
  assert.deepEqual(parseOptionalWeightKg(undefined), { ok: true, value: null });
  assert.deepEqual(parseOptionalWeightKg(null), { ok: true, value: null });
  assert.deepEqual(parseOptionalWeightKg(''), { ok: true, value: null });
  assert.deepEqual(parseOptionalWeightKg('12.3456'), { ok: true, value: 12.346 });
  assert.deepEqual(parseOptionalWeightKg(0.5), { ok: true, value: 0.5 });

  assert.equal(parseOptionalWeightKg(0).ok, false);
  assert.equal(parseOptionalWeightKg(-10).ok, false);
  assert.equal(parseOptionalWeightKg('abc').ok, false);
  assert.equal(parseOptionalWeightKg(Number.POSITIVE_INFINITY).ok, false);
  assert.equal(parseOptionalWeightKg(200000).ok, false);
});

test('getPgErrorCode safely extracts PostgreSQL error codes without throwing', () => {
  assert.equal(getPgErrorCode({ code: '23505' }), '23505');
  assert.equal(getPgErrorCode(new Error('generic')), '');
  assert.equal(getPgErrorCode(null), '');
});
