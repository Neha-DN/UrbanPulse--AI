/**
 * Shared pure validation and state-machine transition guards for UrbanPulse AI.
 * Keeps route handlers concise and makes authorization/workflow rules directly testable.
 */

export const SAFE_UPLOAD_KEY_REGEX = /^[a-f0-9-]+\.(jpg|png|webp)$/i;

export function isValidPositiveIntId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function isSafeUploadStorageKey(storageKey: string): boolean {
  return SAFE_UPLOAD_KEY_REGEX.test(storageKey);
}

export type RideLifecycleStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'INTERRUPTED';

export function canTransitionRideStatus(
  from: string,
  to: RideLifecycleStatus
): boolean {
  if (from === to) return true;
  if (from === 'ACTIVE') {
    return to === 'PAUSED' || to === 'COMPLETED' || to === 'INTERRUPTED';
  }
  if (from === 'PAUSED') {
    return to === 'ACTIVE' || to === 'COMPLETED' || to === 'INTERRUPTED';
  }
  // COMPLETED and INTERRUPTED are terminal states and cannot be reopened to ACTIVE/PAUSED.
  return false;
}

export function canAcceptRideImpacts(rideStatus: string): boolean {
  return rideStatus === 'ACTIVE' || rideStatus === 'PAUSED' || rideStatus === 'INTERRUPTED';
}

export function canWorkerStartTask(complaintStatus: string): boolean {
  return !['RESOLVED', 'CLOSED', 'REJECTED', 'AWAITING_VERIFICATION'].includes(complaintStatus);
}

export function canWorkerSubmitResolution(complaintStatus: string): boolean {
  return !['RESOLVED', 'CLOSED', 'REJECTED'].includes(complaintStatus);
}

export function canAssignComplaint(complaintStatus: string): boolean {
  return !['CLOSED', 'REJECTED'].includes(complaintStatus);
}

export function canVerifyComplaint(complaintStatus: string): boolean {
  return !['CLOSED', 'REJECTED'].includes(complaintStatus);
}

export function parseOptionalWeightKg(
  raw: unknown,
  maxKg = 100000
): { ok: true; value: number | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > maxKg) {
    return {
      ok: false,
      message: `Weight must be a valid positive number up to ${maxKg} kg.`,
    };
  }
  return { ok: true, value: Math.round(num * 1000) / 1000 };
}

export function getPgErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return String((err as { code?: unknown }).code ?? '');
  }
  return '';
}
