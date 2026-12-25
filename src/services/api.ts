import i18n from '../i18n/config.ts';
import { tApiError, tDbDiagnosticsMessage } from '../i18n/helpers.ts';
import { authFetch, clearInMemoryAuthToken, setInMemoryAuthToken } from '../lib/authClient.ts';
import type {
  AuthUserProfile,
  ComplaintCategory,
  ComplaintStatus,
  PriorityLevel,
  RecoveryPathway,
  SystemReadinessResponse,
  UserRole,
  WasteMaterialClass,
} from '../types/domain.ts';

export type ApiErrorCategory =
  | 'NETWORK'
  | 'AUTH_TOKEN'
  | 'CREDENTIALS'
  | 'AUTHORIZATION'
  | 'DATABASE'
  | 'VALIDATION'
  | 'CONFIG'
  | 'SERVER';

function categorizeApiError(status: number, code: string): ApiErrorCategory {
  if (status === 0 || code === 'NETWORK_ERROR') return 'NETWORK';
  if (
    code === 'INVALID_CREDENTIALS' ||
    code === 'INVALID_CURRENT_PASSWORD' ||
    code === 'GOOGLE_ACCOUNT_NO_PASSWORD'
  ) {
    return 'CREDENTIALS';
  }
  if (
    code === 'DATABASE_NOT_CONFIGURED' ||
    code === 'DATABASE_INVALID_CONFIG' ||
    code === 'DATABASE_LOCALHOST_DISALLOWED' ||
    code === 'DATABASE_MIGRATION_PENDING' ||
    code === 'DATABASE_UNREACHABLE' ||
    code === 'DATABASE_AUTH_FAILED' ||
    code === 'DATABASE_MISSING' ||
    code === 'DATABASE_TLS_ERROR' ||
    code === 'DATABASE_ERROR'
  ) {
    return 'DATABASE';
  }
  if (code === 'AUTH_NOT_CONFIGURED') {
    return 'CONFIG';
  }
  if (
    code === 'INVALID_TOKEN' ||
    code === 'TOKEN_EXPIRED' ||
    code === 'SESSION_REVOKED' ||
    code === 'UNAUTHORIZED' ||
    code === 'INVALID_FIREBASE_TOKEN' ||
    code === 'FIREBASE_TOKEN_EXPIRED' ||
    code === 'FIREBASE_PROJECT_MISMATCH' ||
    code === 'MISSING_FIREBASE_TOKEN'
  ) {
    return 'AUTH_TOKEN';
  }
  if (
    code === 'ACCOUNT_DISABLED' ||
    code === 'ACCOUNT_NOT_PROVISIONED' ||
    code === 'FORBIDDEN' ||
    code === 'CSRF_ORIGIN_MISMATCH' ||
    code === 'INVALID_BOOTSTRAP_SECRET' ||
    code === 'BOOTSTRAP_LOCKED' ||
    code === 'UNVERIFIED_GOOGLE_EMAIL' ||
    code === 'ACCOUNT_LINK_CONFLICT' ||
    code === 'GOOGLE_EMAIL_MISMATCH' ||
    code === 'GOOGLE_ACCOUNT_MISMATCH' ||
    code === 'ROLE_MISMATCH'
  ) {
    return 'AUTHORIZATION';
  }
  if (
    code === 'VALIDATION_ERROR' ||
    code === 'EMAIL_ALREADY_EXISTS' ||
    code === 'PASSWORD_ALREADY_SET' ||
    code === 'ACCOUNT_NOT_FOUND' ||
    code === 'INVALID_RESET_TOKEN' ||
    code === 'DUPLICATE_RECORD' ||
    code === 'FIREBASE_MISSING_EMAIL'
  ) {
    return 'VALIDATION';
  }
  if (status === 401) return 'AUTH_TOKEN';
  if (status === 403) return 'AUTHORIZATION';
  return 'SERVER';
}

export class ApiError extends Error {
  status: number;
  code: string;
  category: ApiErrorCategory;
  actualRole?: UserRole;
  expectedRole?: UserRole;
  constructor(
    status: number,
    code: string,
    message: string,
    category?: ApiErrorCategory,
    meta?: { actualRole?: UserRole; expectedRole?: UserRole }
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.category = category ?? categorizeApiError(status, code);
    this.actualRole = meta?.actualRole;
    this.expectedRole = meta?.expectedRole;
  }
}

async function safeRequest(exec: () => Promise<Response>): Promise<Response> {
  try {
    return await exec();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      i18n.t('apiErrors.FIREBASE_NETWORK_ERROR'),
      'NETWORK'
    );
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data['error'] === 'string' ? data['error'] : 'REQUEST_FAILED';
    const rawMessage =
      typeof data['message'] === 'string'
        ? data['message']
        : i18n.t('ui.messages.requestFailedStatus', { status: res.status });
    const message = tApiError(i18n.t.bind(i18n), code, rawMessage);
    const isRole = (v: unknown): v is UserRole =>
      v === 'CITIZEN' || v === 'WORKER' || v === 'ADMINISTRATOR';
    throw new ApiError(res.status, code, message, undefined, {
      actualRole: isRole(data['actualRole']) ? data['actualRole'] : undefined,
      expectedRole: isRole(data['expectedRole']) ? data['expectedRole'] : undefined,
    });
  }
  return data as T;
}

// ==============================================================================
// Health & Auth
// ==============================================================================
export async function fetchSystemReadiness(): Promise<SystemReadinessResponse> {
  return parseResponse<SystemReadinessResponse>(await safeRequest(() => fetch('/api/health')));
}

export interface DatabaseDiagnosticsResponse {
  connected: boolean;
  mode?: 'local' | 'cloudsql';
  configSource?: 'sql_vars' | 'database_url' | 'none';
  isUnixSocket?: boolean;
  sslMode?: 'disabled' | 'required' | 'required-no-verify';
  databaseName?: string | null;
  serverVersion?: string | null;
  tablesFound?: number;
  tablesExpected?: number;
  missingTables?: string[];
  missingColumns?: string[];
  migrationsPending?: boolean;
  missingVars?: string[];
  error?: string;
  errorCode?: string;
  message: string;
}

export async function fetchDatabaseDiagnostics(): Promise<DatabaseDiagnosticsResponse> {
  const res = await safeRequest(() => fetch('/api/health/db'));
  const data = (await res.json().catch(() => ({}))) as Partial<DatabaseDiagnosticsResponse>;
  return {
    connected: Boolean(data.connected),
    mode: data.mode,
    configSource: data.configSource,
    isUnixSocket: data.isUnixSocket,
    sslMode: data.sslMode,
    databaseName: data.databaseName,
    serverVersion: data.serverVersion,
    tablesFound: data.tablesFound,
    tablesExpected: data.tablesExpected,
    missingTables: data.missingTables,
    missingColumns: data.missingColumns,
    migrationsPending: data.migrationsPending,
    missingVars: data.missingVars,
    error: data.error ?? (res.ok ? undefined : 'DATABASE_UNREACHABLE'),
    errorCode: data.errorCode,
    message: tDbDiagnosticsMessage(i18n.t.bind(i18n), {
      ok: res.ok,
      serverVersion: data.serverVersion,
      tablesFound: data.tablesFound,
      tablesExpected: data.tablesExpected,
      message: typeof data.message === 'string' && data.message ? data.message : undefined,
    }),
  };
}

export async function testDatabaseConnectivity(): Promise<DatabaseDiagnosticsResponse> {
  return parseResponse<DatabaseDiagnosticsResponse>(await safeRequest(() => fetch('/api/health/db')));
}

export interface BootstrapStatusResponse {
  databaseConfigured: boolean;
  databaseReachable?: boolean;
  hasAdmin: boolean | null;
  bootstrapAvailable: boolean;
  bootstrapSecretRequired?: boolean;
  bootstrapSecretSource?: 'ENV' | 'ONE_TIME_CONSOLE_TOKEN' | 'EXHAUSTED';
  emailServiceConfigured?: boolean;
  error?: string;
  message?: string;
}

export async function fetchBootstrapStatus(): Promise<BootstrapStatusResponse> {
  const res = await safeRequest(() => fetch('/api/auth/bootstrap-status', { credentials: 'include' }));
  return (await res.json().catch(() => ({
    databaseConfigured: false,
    hasAdmin: null,
    bootstrapAvailable: false,
  }))) as BootstrapStatusResponse;
}

export async function bootstrapFirstAdmin(payload: {
  fullName: string;
  email: string;
  password: string;
  bootstrapSecret?: string;
}): Promise<{ user: AuthUserProfile; token: string; expiresAt: string }> {
  const data = await parseResponse<{ user: AuthUserProfile; token: string; expiresAt: string }>(
    await safeRequest(() =>
      authFetch('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export async function registerCitizenAccount(payload: {
  fullName: string;
  email: string;
  password: string;
  phone?: string;
  wardOrZone?: string;
  preferredCity?: string;
}): Promise<{ user: AuthUserProfile; token: string; expiresAt: string }> {
  const data = await parseResponse<{ user: AuthUserProfile; token: string; expiresAt: string }>(
    await safeRequest(() =>
      authFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export async function loginWithPassword(payload: {
  email: string;
  password: string;
  expectedRole?: UserRole;
}): Promise<{ user: AuthUserProfile; token: string; expiresAt: string }> {
  const data = await parseResponse<{ user: AuthUserProfile; token: string; expiresAt: string }>(
    await safeRequest(() =>
      authFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export async function exchangeFirebaseIdToken(
  idToken: string,
  expectedRole?: UserRole
): Promise<{
  user: AuthUserProfile;
  token: string;
  expiresAt: string;
  isNewUser: boolean;
}> {
  const data = await parseResponse<{
    user: AuthUserProfile;
    token: string;
    expiresAt: string;
    isNewUser: boolean;
  }>(
    await safeRequest(() =>
      authFetch('/api/auth/firebase', {
        method: 'POST',
        body: JSON.stringify(expectedRole ? { idToken, expectedRole } : { idToken }),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export interface CityBackgroundResponse {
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

export async function fetchCityBackground(
  lat: number,
  lng: number,
  opts?: { signal?: AbortSignal }
): Promise<CityBackgroundResponse> {
  const qs = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  return parseResponse<CityBackgroundResponse>(
    await safeRequest(() => fetch(`/api/location/city-view?${qs.toString()}`, { signal: opts?.signal }))
  );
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

export async function searchGlobalCities(
  query: string,
  opts?: { signal?: AbortSignal }
): Promise<{ query: string; results: GlobalCitySearchResult[] }> {
  const qs = new URLSearchParams({ q: query.trim() });
  return parseResponse<{ query: string; results: GlobalCitySearchResult[] }>(
    await safeRequest(() => fetch(`/api/location/city-search?${qs.toString()}`, { signal: opts?.signal }))
  );
}

export async function fetchCityPhotoByName(params: {
  city: string;
  state?: string | null;
  country?: string | null;
  signal?: AbortSignal;
}): Promise<CityBackgroundResponse> {
  const qs = new URLSearchParams({ city: params.city.trim() });
  if (params.state?.trim()) qs.set('state', params.state.trim());
  if (params.country?.trim()) qs.set('country', params.country.trim());
  return parseResponse<CityBackgroundResponse>(
    await safeRequest(() => fetch(`/api/location/city-photo?${qs.toString()}`, { signal: params.signal }))
  );
}

export interface AddressSearchResult {
  lat: number;
  lng: number;
  displayName: string;
  wardOrSuburb: string | null;
  city: string | null;
  type: string | null;
}

export async function searchAddresses(query: string): Promise<{ query: string; results: AddressSearchResult[] }> {
  const qs = new URLSearchParams({ q: query.trim() });
  return parseResponse<{ query: string; results: AddressSearchResult[] }>(
    await safeRequest(() => fetch(`/api/location/search?${qs.toString()}`))
  );
}

export interface ReverseAddressResponse {
  displayName: string | null;
  road: string | null;
  wardOrSuburb: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
}

export async function reverseGeocodeCoords(lat: number, lng: number): Promise<ReverseAddressResponse> {
  const qs = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  return parseResponse<ReverseAddressResponse>(
    await safeRequest(() => fetch(`/api/location/reverse?${qs.toString()}`))
  );
}

export async function logoutSession(): Promise<void> {
  try {
    await safeRequest(() => authFetch('/api/auth/logout', { method: 'POST' }));
  } finally {
    clearInMemoryAuthToken();
  }
}

export async function logoutAllSessions(): Promise<void> {
  try {
    await parseResponse(await safeRequest(() => authFetch('/api/auth/logout-all', { method: 'POST' })));
  } finally {
    clearInMemoryAuthToken();
  }
}

export async function fetchCurrentUserProfile(): Promise<{ user: AuthUserProfile }> {
  return parseResponse<{ user: AuthUserProfile }>(await safeRequest(() => authFetch('/api/auth/me')));
}

export async function updateMyProfile(payload: {
  fullName?: string;
  phone?: string | null;
  wardOrZone?: string | null;
  preferredCity?: string | null;
  preferredLanguage?: 'en' | 'kn' | 'hi' | 'te' | 'ta' | 'ml';
}): Promise<{ user: AuthUserProfile }> {
  return parseResponse(
    await safeRequest(() =>
      authFetch('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
    )
  );
}

export async function changePassword(payload: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean; token: string; expiresAt: string }> {
  const data = await parseResponse<{ ok: boolean; token: string; expiresAt: string }>(
    await safeRequest(() =>
      authFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export async function setPasswordWithGoogleVerification(payload: {
  idToken: string;
  newPassword: string;
  expectedRole?: UserRole;
  expectedEmail?: string;
}): Promise<{ ok: boolean; user: AuthUserProfile; token: string; expiresAt: string; message: string }> {
  const data = await parseResponse<{
    ok: boolean;
    user: AuthUserProfile;
    token: string;
    expiresAt: string;
    message: string;
  }>(
    await safeRequest(() =>
      authFetch('/api/auth/set-password-google', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export async function setPasswordForAuthenticatedGoogleAccount(payload: {
  idToken: string;
  newPassword: string;
}): Promise<{ ok: boolean; user: AuthUserProfile; token: string; expiresAt: string; message: string }> {
  const data = await parseResponse<{
    ok: boolean;
    user: AuthUserProfile;
    token: string;
    expiresAt: string;
    message: string;
  }>(
    await safeRequest(() =>
      authFetch('/api/auth/set-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
  if (data.token) setInMemoryAuthToken(data.token);
  return data;
}

export async function requestPasswordReset(email: string): Promise<{
  ok: boolean;
  emailServiceConfigured: boolean;
  message: string;
}> {
  return parseResponse(
    await safeRequest(() =>
      authFetch('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      })
    )
  );
}

export async function resetPasswordWithToken(payload: {
  token: string;
  newPassword: string;
}): Promise<{ ok: boolean; message: string }> {
  return parseResponse(
    await safeRequest(() =>
      authFetch('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    )
  );
}

// ==============================================================================
// File Uploads & AI Endpoints
// ==============================================================================
export interface UploadedImageMeta {
  storageKey: string;
  originalFilename: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
  sha256Hash: string;
  url?: string;
  clientBrightness?: number | null;
  clientSharpness?: number | null;
}

export async function uploadImageFile(
  file: File,
  opts?: { signal?: AbortSignal }
): Promise<{ file: UploadedImageMeta; url: string }> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await safeRequest(() =>
    authFetch('/api/uploads', {
      method: 'POST',
      body: formData,
      signal: opts?.signal,
    })
  );
  return parseResponse(res);
}

export interface AiTimingsMs {
  readMs?: number;
  inferenceMs?: number;
  totalMs?: number;
  cacheHit?: boolean;
}

export interface CivicImageAnalysisResponse {
  status: 'COMPLETED' | 'UNCERTAIN' | 'MODEL_NOT_AVAILABLE' | 'FAILED';
  domain: 'CIVIC_ISSUE_DETECTION';
  modelName?: string;
  is_civic_issue?: boolean;
  uncertain?: boolean;
  predicted_category: ComplaintCategory | null;
  category_label?: string;
  confidence: number | null;
  severity?: PriorityLevel;
  description?: string;
  suggested_title?: string;
  suggested_priority?: PriorityLevel;
  recommended_department?: string;
  recommended_department_code?: string;
  manualFallbackAllowed?: boolean;
  explanation: string;
  language?: string;
  sourceLanguage?: string;
  timingsMs?: AiTimingsMs;
  error?: string;
}

export async function requestCivicAiDetection(input: {
  storageKey?: string;
  file?: File;
  language?: string;
  bypassCache?: boolean;
  signal?: AbortSignal;
}): Promise<CivicImageAnalysisResponse> {
  if (input.file) {
    const formData = new FormData();
    formData.append('file', input.file);
    if (input.language) formData.append('language', input.language);
    if (input.bypassCache) formData.append('bypassCache', 'true');
    const res = await safeRequest(() =>
      authFetch('/api/ai/civic-detect', {
        method: 'POST',
        body: formData,
        signal: input.signal,
      })
    );
    return parseResponse<CivicImageAnalysisResponse>(res);
  }
  const res = await safeRequest(() =>
    authFetch('/api/ai/civic-detect', {
      method: 'POST',
      body: JSON.stringify({
        storageKey: input.storageKey,
        ...(input.language ? { language: input.language } : {}),
        ...(input.bypassCache ? { bypassCache: true } : {}),
      }),
      signal: input.signal,
    })
  );
  return parseResponse<CivicImageAnalysisResponse>(res);
}

export type EvidenceRelevanceStatus =
  | 'RELEVANT'
  | 'PARTIALLY_RELEVANT'
  | 'POTENTIALLY_UNRELATED'
  | 'UNCLEAR';

export type EvidenceWorkStatus =
  | 'VISIBLE_PROGRESS'
  | 'INCOMPLETE_WORK'
  | 'NO_VISIBLE_CHANGE'
  | 'UNABLE_TO_VERIFY';

export type EvidenceImageIssue =
  | 'BLURRY'
  | 'DARK'
  | 'OVEREXPOSED'
  | 'OBSTRUCTED'
  | 'INCOMPLETE_FRAMING'
  | 'LOW_RESOLUTION'
  | 'POTENTIALLY_UNRELATED';

export type EvidenceQualityLevel = 'GOOD' | 'FAIR' | 'POOR' | 'UNUSABLE';

export type RecommendedAdminAction =
  | 'APPROVE_CANDIDATE'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'REQUEST_MORE_EVIDENCE'
  | 'REJECT_AND_REWORK';

export interface EvidenceGeminiAnalysisResponse {
  status: 'COMPLETED' | 'UNCERTAIN' | 'MODEL_NOT_AVAILABLE' | 'FAILED';
  domain: 'EVIDENCE_QUALITY';
  modelName?: string;
  modelVersion?: string;
  analysisRecordId?: number | null;
  complaintId: number;
  trackingCode: string;
  comparedWithBefore: boolean;
  afterSha256?: string;
  beforeSha256?: string | null;
  visible_content: string;
  is_relevant_to_complaint: boolean;
  relevance_status: EvidenceRelevanceStatus;
  work_evidence_status: EvidenceWorkStatus;
  before_after_comparison: string | null;
  image_issues: EvidenceImageIssue[];
  evidence_quality: EvidenceQualityLevel;
  confidence: number;
  explanation: string;
  recommended_admin_action: RecommendedAdminAction;
  requires_human_review: true;
  can_auto_resolve: false;
  language?: string;
  sourceLanguage?: string;
  timingsMs?: AiTimingsMs;
  error?: string;
  message?: string;
}

export async function requestEvidenceGeminiAnalysis(input: {
  complaintId: number;
  file?: File;
  storageKey?: string;
  workerNotes?: string;
  language?: string;
  bypassCache?: boolean;
  signal?: AbortSignal;
}): Promise<EvidenceGeminiAnalysisResponse> {
  if (input.file) {
    const formData = new FormData();
    formData.append('file', input.file);
    formData.append('complaintId', String(input.complaintId));
    if (input.storageKey) formData.append('storageKey', input.storageKey);
    if (input.workerNotes) formData.append('workerNotes', input.workerNotes);
    if (input.language) formData.append('language', input.language);
    if (input.bypassCache) formData.append('bypassCache', 'true');
    const res = await safeRequest(() =>
      authFetch('/api/ai/evidence-analyze', {
        method: 'POST',
        body: formData,
        signal: input.signal,
      })
    );
    return parseResponse<EvidenceGeminiAnalysisResponse>(res);
  }

  const res = await safeRequest(() =>
    authFetch('/api/ai/evidence-analyze', {
      method: 'POST',
      body: JSON.stringify({
        complaintId: input.complaintId,
        storageKey: input.storageKey,
        ...(input.workerNotes ? { workerNotes: input.workerNotes } : {}),
        ...(input.language ? { language: input.language } : {}),
        ...(input.bypassCache ? { bypassCache: true } : {}),
      }),
      signal: input.signal,
    })
  );
  return parseResponse<EvidenceGeminiAnalysisResponse>(res);
}

export interface WasteClassificationResponse {
  available?: boolean;
  status?: 'COMPLETED' | 'UNCERTAIN' | 'MODEL_NOT_AVAILABLE' | 'FAILED' | 'IMAGE_REQUIRED';
  error?: string;
  domain?: 'WASTE_CLASSIFICATION';
  modelName?: string;
  modelVersion?: string | null;
  predictedClass?: WasteMaterialClass | null;
  confidenceScore?: number | null;
  topPredictions?: Array<{ category: WasteMaterialClass; confidence: number }>;
  probabilities?: Record<string, number> | null;
  uncertaintyFlag?: boolean;
  requiresManualReview?: boolean;
  manualFallbackAllowed?: boolean;
  sourceLanguage?: string;
  timingsMs?: AiTimingsMs;
  explanation?: string;
  message?: string;
}

export async function requestWasteAiClassification(
  input: boolean | { isManualOther: boolean; file?: File; storageKey?: string; language?: string; signal?: AbortSignal }
): Promise<WasteClassificationResponse> {
  const opts = typeof input === 'boolean' ? { isManualOther: input } : input;
  let res: Response;
  if (opts.file) {
    const formData = new FormData();
    formData.append('file', opts.file);
    formData.append('isManualOther', String(Boolean(opts.isManualOther)));
    if (opts.language) formData.append('language', opts.language);
    res = await safeRequest(() =>
      authFetch('/api/ai/waste-classify', {
        method: 'POST',
        body: formData,
        signal: opts.signal,
      })
    );
  } else {
    res = await safeRequest(() =>
      authFetch('/api/ai/waste-classify', {
        method: 'POST',
        body: JSON.stringify({
          isManualOther: Boolean(opts.isManualOther),
          ...(opts.storageKey ? { storageKey: opts.storageKey } : {}),
          ...(opts.language ? { language: opts.language } : {}),
        }),
        signal: opts.signal,
      })
    );
  }
  return (await res.json().catch(() => ({}))) as WasteClassificationResponse;
}

export interface EvidenceQualityCheckResponse {
  available: boolean;
  status: 'PASSED' | 'FLAGGED' | 'INVALID_IMAGE' | 'MODEL_NOT_AVAILABLE' | 'FAILED';
  modelName: string;
  modelVersion: string | null;
  blurScore: number | null;
  brightnessScore: number | null;
  contrastScore?: number | null;
  processingTimeMs?: number | null;
  resolution: { width: number; height: number } | null;
  sha256Hash: string | null;
  perceptualHash: string | null;
  duplicateWarning: boolean;
  duplicateMatches: Array<{ source: string; matchType: string; hammingDistance?: number }>;
  flags: string[];
  reasons: string[];
  requiresHumanReview: boolean;
  canAutoResolve: boolean;
  sourceLanguage?: string;
  timingsMs?: AiTimingsMs;
  disclaimer: string;
}

export async function requestEvidenceQualityCheck(input: {
  storageKey?: string;
  file?: File;
  complaintId?: number;
  language?: string;
  signal?: AbortSignal;
}): Promise<EvidenceQualityCheckResponse> {
  let res: Response;
  if (input.file) {
    const formData = new FormData();
    formData.append('file', input.file);
    if (input.complaintId) formData.append('complaintId', String(input.complaintId));
    if (input.language) formData.append('language', input.language);
    res = await safeRequest(() =>
      authFetch('/api/ai/evidence-check', {
        method: 'POST',
        body: formData,
        signal: input.signal,
      })
    );
  } else {
    res = await safeRequest(() =>
      authFetch('/api/ai/evidence-check', {
        method: 'POST',
        body: JSON.stringify({
          storageKey: input.storageKey,
          ...(input.complaintId ? { complaintId: input.complaintId } : {}),
          ...(input.language ? { language: input.language } : {}),
        }),
        signal: input.signal,
      })
    );
  }
  return (await res.json().catch(() => ({}))) as EvidenceQualityCheckResponse;
}

export async function requestContextualExplanation(payload: {
  topic: 'PRIORITY' | 'WASTE_PATHWAY' | 'DRAINAGE_RELAY';
  context: string;
  language?: string;
  signal?: AbortSignal;
}): Promise<{
  explanation: string | null;
  disclaimer: string;
  model: string;
  sourceLanguage?: string;
  timingsMs?: AiTimingsMs;
}> {
  const { signal, ...body } = payload;
  return parseResponse(
    await safeRequest(() =>
      authFetch('/api/ai/explain', {
        method: 'POST',
        body: JSON.stringify(body),
        signal,
      })
    )
  );
}

export interface TranslateAiTextsResponse {
  translations: string[];
  targetLanguage: string;
  cacheHit: boolean;
  partialCacheHit: boolean;
  failed: boolean;
  errorCode?: string;
  translationMs: number;
}

export async function translateAiTexts(payload: {
  texts: string[];
  targetLanguage: string;
  sourceLanguage?: string | null;
  signal?: AbortSignal;
}): Promise<TranslateAiTextsResponse> {
  const { signal, ...body } = payload;
  const res = await safeRequest(() =>
    authFetch('/api/ai/translate', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    })
  );
  const data = (await res.json().catch(() => ({}))) as Partial<TranslateAiTextsResponse>;
  return {
    translations: Array.isArray(data.translations) ? data.translations : payload.texts,
    targetLanguage: data.targetLanguage ?? payload.targetLanguage,
    cacheHit: Boolean(data.cacheHit),
    partialCacheHit: Boolean(data.partialCacheHit),
    failed: !res.ok || Boolean(data.failed),
    errorCode: data.errorCode,
    translationMs: typeof data.translationMs === 'number' ? data.translationMs : 0,
  };
}

// ==============================================================================
// Portal Summaries & Shared Complaints
// ==============================================================================
export interface ComplaintListItem {
  id: number;
  trackingCode: string;
  category: ComplaintCategory;
  customCategoryLabel: string | null;
  title: string;
  description: string;
  priority: PriorityLevel;
  priorityFactors: string[];
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  addressText: string | null;
  wardOrZone: string | null;
  locationSource?: 'GPS' | 'MANUAL_MAP' | 'SEARCH';
  slaDeadlineAt: string | null;
  isDrainageFollowUp: boolean;
  requiresFollowUpTransport: boolean;
  parentComplaintId: number | null;
  reportedAt: string;
  resolvedAt: string | null;
  rejectionReason: string | null;
  departmentName: string | null;
  reporterName: string | null;
}

export interface MapMarkerFacility {
  id: number;
  facilityCode: string;
  name: string;
  facilityType: string;
  latitude: number;
  longitude: number;
  operatingStatus: string;
  acceptedMaterials: string[];
  availableCapacityTons: string;
}

export async function fetchCitizenSummary() {
  return parseResponse<{
    counts: {
      total: number;
      pending: number;
      verified: number;
      inProgress: number;
      resolved: number;
      closed: number;
      rejected: number;
    };
  }>(await authFetch('/api/citizen/summary'));
}

export async function fetchWorkerSummary() {
  return parseResponse<{
    profile: { employeeId: string; assignedArea: string; departmentName: string; isAvailable?: boolean } | null;
    counts: {
      assigned: number;
      active: number;
      awaitingVerification: number;
      completed: number;
      overdue: number;
      highPriority: number;
    };
    karma: {
      karmaScore: number | null;
      karmaBadge: string;
      slaCompliancePercent: number | null;
      verificationSuccessPercent: number | null;
      avgCitizenRating: number | null;
      feedbackCount: number;
    } | null;
  }>(await authFetch('/api/worker/summary'));
}

export async function updateWorkerAvailability(isAvailable: boolean) {
  return parseResponse<{ ok: boolean; isAvailable: boolean }>(
    await authFetch('/api/worker/availability', {
      method: 'PATCH',
      body: JSON.stringify({ isAvailable }),
    })
  );
}

export async function fetchAdminSummary(departmentId?: string | number) {
  const qs = departmentId ? `?departmentId=${encodeURIComponent(String(departmentId))}` : '';
  return parseResponse<{
    selectedDepartment: { id: number; code: string; name: string } | null;
    metrics: {
      totalComplaints: number;
      pendingComplaints: number;
      verifiedComplaints: number;
      assignedComplaints: number;
      inProgressComplaints: number;
      resolvedComplaints: number;
      closedComplaints: number;
      overdueComplaints: number;
      slaBreaches: number;
      activeFacilities: number;
      totalFacilities: number;
      wasteRecords: number;
      registeredWorkers: number;
      activeWorkers: number;
      auditEvents: number;
      openDisputes: number;
      resolutionRatePercent: number | null;
      slaCompliancePercent: number | null;
    };
  }>(await authFetch(`/api/admin/summary${qs}`));
}

export async function fetchComplaints(params: {
  category?: string;
  status?: string;
  priority?: string;
  departmentId?: string | number;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
} = {}): Promise<{ complaints: ComplaintListItem[] }> {
  const qs = new URLSearchParams();
  if (params.category) qs.set('category', params.category);
  if (params.status) qs.set('status', params.status);
  if (params.priority) qs.set('priority', params.priority);
  if (params.departmentId) qs.set('departmentId', String(params.departmentId));
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.search) qs.set('search', params.search);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return parseResponse(await authFetch(`/api/complaints${query}`));
}

export async function fetchComplaintDetail(id: number): Promise<Record<string, unknown>> {
  return parseResponse(await authFetch(`/api/complaints/${id}`));
}

export async function submitComplaintFeedback(
  complaintId: number,
  payload: { rating: number; comment?: string }
) {
  return parseResponse<{ feedback: { id: number; rating: number; comment: string | null; createdAt: string } }>(
    await authFetch(`/api/complaints/${complaintId}/feedback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

export async function adminTriageVerifyComplaint(id: number, reason?: string) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/triage-verify`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
  );
}

export async function adminRejectComplaint(id: number, reason: string) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
  );
}

export async function adminCloseComplaint(id: number, reason?: string) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/close`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
  );
}

export async function adminExtendComplaintSla(id: number, extendHours: number, reason: string) {
  return parseResponse<{ ok: boolean; slaDeadlineAt: string }>(
    await authFetch(`/api/admin/complaints/${id}/extend-sla`, {
      method: 'POST',
      body: JSON.stringify({ extendHours, reason }),
    })
  );
}

export async function adminUpdateComplaintCategory(id: number, category: ComplaintCategory, reason: string) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/category`, {
      method: 'PATCH',
      body: JSON.stringify({ category, reason }),
    })
  );
}

export async function adminUpdateWorker(
  userId: number,
  payload: {
    fullName?: string;
    phone?: string | null;
    departmentId?: number;
    assignedArea?: string;
    specialization?: string | null;
    isAvailable?: boolean;
  }
) {
  return parseResponse(
    await authFetch(`/api/admin/workers/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  );
}

export interface PublicMapIssue {
  id: number;
  trackingCode: string;
  category: ComplaintCategory;
  customCategoryLabel: string | null;
  title: string;
  description: string;
  priority: PriorityLevel;
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  addressText: string | null;
  wardOrZone: string | null;
  locationSource?: 'GPS' | 'MANUAL_MAP' | 'SEARCH';
  reportedAt: string;
  resolvedAt: string | null;
  distanceKm: number | null;
  distanceMeters: number | null;
}

export async function fetchPublicMapIssues(params: {
  category?: string;
  status?: string;
  priority?: string;
  lat?: number;
  lng?: number;
  radiusMeters?: number;
} = {}): Promise<{
  issues: PublicMapIssue[];
  totalPublicIssues: number;
  filteredByRadius: number | null;
  referenceLocation: { lat: number; lng: number } | null;
}> {
  const qs = new URLSearchParams();
  if (params.category) qs.set('category', params.category);
  if (params.status) qs.set('status', params.status);
  if (params.priority) qs.set('priority', params.priority);
  if (typeof params.lat === 'number' && Number.isFinite(params.lat)) qs.set('lat', String(params.lat));
  if (typeof params.lng === 'number' && Number.isFinite(params.lng)) qs.set('lng', String(params.lng));
  if (typeof params.radiusMeters === 'number' && params.radiusMeters > 0) {
    qs.set('radiusMeters', String(params.radiusMeters));
  }
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return parseResponse(await safeRequest(() => fetch(`/api/complaints/public-map${query}`)));
}

export async function fetchMapData(params: {
  category?: string;
  status?: string;
  priority?: string;
} = {}): Promise<{ complaints: ComplaintListItem[]; facilities: MapMarkerFacility[] }> {
  const qs = new URLSearchParams();
  if (params.category) qs.set('category', params.category);
  if (params.status) qs.set('status', params.status);
  if (params.priority) qs.set('priority', params.priority);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return parseResponse(await authFetch(`/api/complaints/map${query}`));
}

export async function submitComplaint(payload: {
  category: ComplaintCategory;
  customCategoryLabel?: string;
  title: string;
  description: string;
  latitude: number;
  longitude: number;
  addressText?: string;
  wardOrZone?: string;
  locationSource: 'GPS' | 'MANUAL_MAP' | 'SEARCH';
  locationAccuracyMeters?: number | null;
  safetyHazard?: boolean;
  roadObstruction?: boolean;
  idempotencyKey?: string;
  images?: UploadedImageMeta[];
  aiAnalysis?: {
    status: 'COMPLETED' | 'UNCERTAIN';
    modelName: string;
    predictedCategory?: ComplaintCategory | null;
    severity?: PriorityLevel | null;
    confidence?: number | null;
    description?: string | null;
    suggestedPriority?: PriorityLevel | null;
    recommendedDepartment?: string | null;
    uncertain?: boolean;
  } | null;
}) {
  return parseResponse<{
    complaint: ComplaintListItem;
    priorityEvaluation: { priority: PriorityLevel; score: number; factors: string[] };
    targetHours: number;
  }>(
    await authFetch('/api/complaints', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

// ==============================================================================
// Worker Endpoints
// ==============================================================================
export async function fetchWorkerTasks() {
  return parseResponse<{ tasks: ComplaintListItem[] }>(await authFetch('/api/worker/tasks'));
}

export async function workerAcknowledgeTask(id: number) {
  return parseResponse(await authFetch(`/api/worker/tasks/${id}/acknowledge`, { method: 'POST' }));
}

export async function workerStartTask(id: number, notes?: string) {
  return parseResponse(
    await authFetch(`/api/worker/tasks/${id}/start`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    })
  );
}

export async function workerAddNote(id: number, note: string) {
  return parseResponse(
    await authFetch(`/api/worker/tasks/${id}/notes`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    })
  );
}

export async function workerSubmitResolution(
  id: number,
  payload: {
    workerNotes: string;
    afterImage?: UploadedImageMeta | null;
    remainingDebris?: boolean;
    debrisDescription?: string;
    estimatedDebrisWeightKg?: number;
  }
) {
  return parseResponse<{
    qualityAssessment: { flags: string[]; flaggedForHumanReview: boolean; summary: string };
    followUpTask: { trackingCode: string; title: string } | null;
  }>(
    await authFetch(`/api/worker/tasks/${id}/submit-resolution`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

export async function fetchWorkerPerformance() {
  return parseResponse<{
    profile: { employeeId: string; assignedArea: string; departmentName: string; specialization: string | null } | null;
    liveMetrics: {
      tasksAssigned: number;
      tasksCompleted: number;
      tasksOverdue: number;
      slaCompliancePercent: number | null;
      verificationSuccessPercent: number | null;
      computedScore: number | null;
    };
    reviews: Array<Record<string, unknown>>;
  }>(await authFetch('/api/worker/performance'));
}

export async function fetchWorkerWasteTasks() {
  return parseResponse<{ tasks: Array<Record<string, unknown>> }>(await authFetch('/api/worker/waste-tasks'));
}

// ==============================================================================
// Admin Endpoints
// ==============================================================================
export async function adminAssignComplaint(
  id: number,
  payload: { workerUserId: number; departmentId?: number; notes?: string }
) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/assign`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

export async function adminOverridePriority(
  id: number,
  payload: { priority: PriorityLevel; reason: string }
) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/priority`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  );
}

export async function adminVerifyComplaint(
  id: number,
  payload: { verificationId?: number; outcome: 'APPROVED' | 'MORE_EVIDENCE_REQUESTED' | 'REJECTED'; reason: string }
) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/verify`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

export async function adminReopenComplaint(id: number, reason: string) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/reopen`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
  );
}

export async function adminEscalateComplaint(id: number, reason: string) {
  return parseResponse(
    await authFetch(`/api/admin/complaints/${id}/escalate`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
  );
}

export async function adminCheckSlaBreaches() {
  return parseResponse<{ breachedFound: number; escalatedCount: number }>(
    await authFetch('/api/admin/sla/check-breaches', { method: 'POST' })
  );
}

export interface AdminDepartmentItem {
  id: number;
  code: string;
  name: string;
  description: string | null;
  defaultSlaHours: number;
  isActive: boolean;
  workerCount: number;
  activeWorkerCount: number;
  totalComplaints: number;
  pendingComplaints: number;
  inProgressComplaints: number;
  resolvedComplaints: number;
  overdueComplaints: number;
  slaBreaches: number;
  resolutionRatePercent: number | null;
  slaCompliancePercent: number | null;
}

export async function fetchAdminDepartments() {
  return parseResponse<{
    departments: AdminDepartmentItem[];
  }>(await authFetch('/api/admin/departments'));
}

export async function createDepartment(payload: { code: string; name: string; description?: string; defaultSlaHours: number }) {
  return parseResponse(await authFetch('/api/admin/departments', { method: 'POST', body: JSON.stringify(payload) }));
}

export async function updateDepartment(
  id: number,
  payload: { name?: string; description?: string | null; defaultSlaHours?: number; isActive?: boolean }
) {
  return parseResponse<{ department: { id: number; code: string; name: string; isActive: boolean } }>(
    await authFetch(`/api/admin/departments/${id}`, { method: 'PATCH', body: JSON.stringify(payload) })
  );
}

export interface AdminWorkerItem {
  userId: number;
  fullName: string;
  email: string;
  phone?: string | null;
  isActive?: boolean;
  employeeId: string;
  departmentId: number;
  departmentName: string;
  assignedArea: string;
  specialization?: string | null;
  isAvailable: boolean;
  civicTrustScore?: number | null;
  performanceLevel?: string | null;
  activeTasks?: number;
  completedTasks?: number;
}

export async function fetchAdminWorkers(departmentId?: string | number) {
  const qs = departmentId ? `?departmentId=${encodeURIComponent(String(departmentId))}` : '';
  return parseResponse<{
    workers: AdminWorkerItem[];
  }>(await authFetch(`/api/admin/workers${qs}`));
}

export async function adminResetWorkerPassword(userId: number, newPassword: string) {
  return parseResponse<{ ok: boolean; userId: number; message: string }>(
    await authFetch(`/api/admin/workers/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    })
  );
}

export async function authorizeWorker(payload: {
  email: string;
  fullName?: string;
  password?: string;
  phone?: string;
  employeeId: string;
  departmentId: number;
  assignedArea: string;
  specialization?: string;
}): Promise<{ ok: boolean; userId: number; created: boolean }> {
  return parseResponse(await authFetch('/api/admin/workers', { method: 'POST', body: JSON.stringify(payload) }));
}

export async function adminCreateUser(payload: {
  fullName: string;
  email: string;
  password: string;
  role: 'WORKER' | 'ADMINISTRATOR';
  phone?: string;
  employeeId?: string;
  departmentId?: number;
  assignedArea?: string;
  specialization?: string;
}) {
  return parseResponse<{
    user: {
      id: number;
      email: string;
      fullName: string;
      role: string;
      isActive: boolean;
      emailVerified: boolean;
      createdAt: string;
    };
  }>(await authFetch('/api/admin/users', { method: 'POST', body: JSON.stringify(payload) }));
}

export async function fetchAdminUsers() {
  return parseResponse<{
    users: Array<{
      id: number;
      email: string;
      fullName: string;
      role: string;
      isActive: boolean;
      emailVerified: boolean;
      createdAt: string;
    }>;
  }>(await authFetch('/api/admin/users'));
}

export async function toggleUserActive(userId: number, isActive: boolean) {
  return parseResponse(
    await authFetch(`/api/admin/users/${userId}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    })
  );
}

export async function fetchSlaPolicies() {
  return parseResponse<{
    policies: Array<{
      id: number;
      name: string;
      category: ComplaintCategory;
      priority: PriorityLevel;
      targetHours: number;
      warningThresholdPercent: number;
      autoEscalateOnBreach: boolean;
    }>;
  }>(await authFetch('/api/admin/sla-policies'));
}

export async function saveSlaPolicy(payload: {
  name: string;
  category: ComplaintCategory;
  priority: PriorityLevel;
  targetHours: number;
  warningThresholdPercent: number;
  autoEscalateOnBreach: boolean;
}) {
  return parseResponse(await authFetch('/api/admin/sla-policies', { method: 'POST', body: JSON.stringify(payload) }));
}

export async function fetchAuditLogs() {
  return parseResponse<{
    logs: Array<{
      id: number;
      action: string;
      entityType: string;
      entityId: string | null;
      actorRole: string | null;
      actorName: string | null;
      detailsJson: Record<string, unknown> | null;
      createdAt: string;
    }>;
  }>(await authFetch('/api/admin/audit-logs'));
}

export async function fetchAdminAnalytics() {
  return parseResponse<{
    totals: {
      complaints: number;
      resolved: number;
      wasteRecords: number;
      totalEstimatedKg: number;
      avgResolutionHours: number | null;
      slaMet: number;
      slaBreached: number;
    };
    complaintsByCategory: Array<{ name: string; value: number }>;
    complaintsByPriority: Array<{ name: string; value: number }>;
    complaintsByStatus: Array<{ name: string; value: number }>;
    wasteByMaterial: Array<{ name: string; value: number }>;
    wasteByPathway: Array<{ name: string; value: number }>;
    facilityUtilization: Array<{
      name: string;
      utilizationPercent: number;
      usedTons: number;
      capacityTons: number;
      status: string;
    }>;
  }>(await authFetch('/api/admin/analytics'));
}

export async function seedDemoData() {
  return parseResponse<{ ok: boolean; message: string }>(
    await authFetch('/api/admin/seed-demo', { method: 'POST' })
  );
}

// ==============================================================================
// Waste, Facilities & 10-Stage Tracking
// ==============================================================================
export interface RecoveryFacilityItem {
  id: number;
  facilityCode: string;
  name: string;
  facilityType: string;
  address: string;
  city: string | null;
  latitude: number;
  longitude: number;
  acceptedMaterials: string[];
  acceptedPathways: string[];
  capacityTonsPerDay: string;
  availableCapacityTons: string;
  processingCapability: string;
  specialHandlingAuthorized: boolean;
  eWasteAuthorized: boolean;
  operatingStatus: 'ACTIVE' | 'LIMITED_CAPACITY' | 'MAINTENANCE' | 'OFFLINE';
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface WasteRecordItem {
  id: number;
  wasteCode: string;
  sourceComplaintId: number | null;
  materialClass: WasteMaterialClass | null;
  isManualOther: boolean;
  manualOtherDescription: string | null;
  recoveryPathway: RecoveryPathway;
  pathwayRationale: string | null;
  contaminationWarning: boolean;
  estimatedWeightKg: string | null;
  collectionLatitude: number;
  collectionLongitude: number;
  currentStage: string;
  matchedFacilityId: number | null;
  createdAt: string;
}

export async function fetchFacilities(): Promise<{ facilities: RecoveryFacilityItem[] }> {
  return parseResponse(await authFetch('/api/facilities'));
}

export async function createFacility(payload: Record<string, unknown>) {
  return parseResponse(await authFetch('/api/facilities', { method: 'POST', body: JSON.stringify(payload) }));
}

export async function updateFacility(id: number, payload: Record<string, unknown>) {
  return parseResponse(
    await authFetch(`/api/facilities/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  );
}

export async function deleteFacility(id: number): Promise<{ ok: boolean; deletedId: number }> {
  return parseResponse(
    await authFetch(`/api/facilities/${id}`, {
      method: 'DELETE',
    })
  );
}

export async function fetchWasteRecords(): Promise<{ records: WasteRecordItem[] }> {
  return parseResponse(await authFetch('/api/waste'));
}

export async function createWasteRecord(payload: {
  sourceComplaintId?: number;
  isManualOther: boolean;
  materialClass?: WasteMaterialClass | null;
  manualOtherDescription?: string;
  isContaminated?: boolean;
  isMixed?: boolean;
  contaminationNotes?: string;
  estimatedWeightKg?: number;
  collectionLatitude: number;
  collectionLongitude: number;
  aiClassification?: {
    modelName: string;
    modelVersion?: string | null;
    status: 'COMPLETED' | 'UNCERTAIN';
    predictedClass: WasteMaterialClass;
    confidenceScore: number;
    uncertaintyFlag?: boolean;
    classProbabilities?: Record<string, number> | null;
  } | null;
}) {
  return parseResponse<{
    record: WasteRecordItem;
    pathwayRecommendation: {
      pathway: RecoveryPathway;
      rationale: string;
      contaminationWarning: boolean;
      needsHumanReview: boolean;
    };
    modelStatus: string;
  }>(await authFetch('/api/waste', { method: 'POST', body: JSON.stringify(payload) }));
}

export async function fetchWasteDetail(id: number): Promise<Record<string, unknown>> {
  return parseResponse(await authFetch(`/api/waste/${id}`));
}

export interface FacilityMatchItem {
  facilityId: number;
  facilityCode: string;
  name: string;
  facilityType: string;
  address: string | null;
  city: string | null;
  acceptedMaterials: string[];
  capacityTonsPerDay: number;
  availableCapacityTons: number;
  operatingStatus: 'ACTIVE' | 'LIMITED_CAPACITY' | 'MAINTENANCE' | 'OFFLINE';
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  distanceKm: number;
  isEligible: boolean;
  isRecommended: boolean;
  rank: number;
  suitabilityReasons: string[];
  rejectionReasons: string[];
}

export async function runFacilityMatching(wasteId: number) {
  return parseResponse<{
    wasteCode: string;
    materialClass: WasteMaterialClass;
    recoveryPathway: RecoveryPathway;
    estimatedWeightKg: number | null;
    totalFacilitiesCount: number;
    eligibleCount: number;
    matches: FacilityMatchItem[];
    recommendedFacility: FacilityMatchItem | null;
  }>(await authFetch(`/api/waste/${wasteId}/match-facilities`, { method: 'POST' }));
}

export async function assignWasteCollection(wasteId: number, workerUserId: number) {
  return parseResponse(
    await authFetch(`/api/waste/${wasteId}/assign-collection`, {
      method: 'POST',
      body: JSON.stringify({ workerUserId }),
    })
  );
}

export async function markWasteCollected(wasteId: number, collectedWeightKg?: number, notes?: string) {
  return parseResponse(
    await authFetch(`/api/waste/${wasteId}/collect`, {
      method: 'POST',
      body: JSON.stringify({ collectedWeightKg, notes }),
    })
  );
}

export async function recordWasteTransport(wasteId: number, vehicleRef: string, notes?: string) {
  return parseResponse(
    await authFetch(`/api/waste/${wasteId}/transport`, {
      method: 'POST',
      body: JSON.stringify({ vehicleRef, notes }),
    })
  );
}

export async function submitWasteDelivery(
  wasteId: number,
  destinationFacilityId: number,
  deliveredWeightKg?: number,
  deliveryNotes?: string
) {
  return parseResponse(
    await authFetch(`/api/waste/${wasteId}/deliver`, {
      method: 'POST',
      body: JSON.stringify({ destinationFacilityId, deliveredWeightKg, deliveryNotes }),
    })
  );
}

export async function confirmFacilityReceipt(
  wasteId: number,
  facilityId: number,
  receivedWeightKg?: number,
  receiptNotes?: string
) {
  return parseResponse(
    await authFetch(`/api/waste/${wasteId}/confirm-receipt`, {
      method: 'POST',
      body: JSON.stringify({ facilityId, receivedWeightKg, receiptNotes }),
    })
  );
}

export async function confirmWasteRecovery(wasteId: number) {
  return parseResponse(await authFetch(`/api/waste/${wasteId}/confirm-recovery`, { method: 'POST' }));
}

// ==============================================================================
// Worker CivicTrust Score, Disputes & Notifications
// ==============================================================================
export interface WorkerAchievementItem {
  id: string;
  label: string;
  description: string;
}

export interface WorkerKarmaSummary {
  workerUserId: number;
  fullName: string;
  email: string;
  employeeId: string;
  departmentId: number;
  departmentName: string;
  assignedArea: string;
  isAvailable: boolean;
  isActive: boolean;
  tasksAssigned: number;
  tasksCompleted: number;
  tasksOverdue: number;
  onTimeCompletions: number;
  onTimePercent: number | null;
  slaCompliancePercent: number | null;
  verificationApproved: number;
  verificationRejected: number;
  verificationTotalDecided: number;
  verificationSuccessPercent: number | null;
  reopenedTasks: number;
  feedbackCount: number;
  avgCitizenRating: number | null;
  baseScore: number | null;
  penaltyTotal: number;
  adminAdjustmentTotal: number;
  karmaScore: number | null;
  karmaBadge: string;
  openDisputesCount: number;
  formulaDescription: string;
}

export interface WorkerKarmaEventItem {
  id: number;
  workerUserId: number;
  eventType: string;
  pointsDelta: string;
  scoreAfter: string | null;
  complaintId: number | null;
  trackingCode: string | null;
  reason: string;
  isAdminAdjustment: boolean;
  createdByName: string | null;
  disputeStatus: string | null;
  disputeNote: string | null;
  disputedAt: string | null;
  createdAt: string;
}

export interface CitizenFeedbackItem {
  id: number;
  complaintId: number;
  trackingCode: string;
  rating: number;
  comment: string | null;
  createdAt: string;
}

export async function fetchMyWorkerKarma() {
  return parseResponse<{
    summary: WorkerKarmaSummary;
    achievements: WorkerAchievementItem[];
    events: WorkerKarmaEventItem[];
    feedback: CitizenFeedbackItem[];
  }>(await authFetch('/api/civic-trust/worker/me'));
}

export async function submitWorkerKarmaDispute(eventId: number, note: string) {
  return parseResponse(
    await authFetch(`/api/civic-trust/worker/events/${eventId}/dispute`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    })
  );
}

export async function fetchAdminWorkerKarmas() {
  return parseResponse<{ workers: WorkerKarmaSummary[] }>(await authFetch('/api/civic-trust/admin/workers'));
}

export async function fetchAdminWorkerKarmaDetail(workerUserId: number) {
  return parseResponse<{
    summary: WorkerKarmaSummary;
    achievements: WorkerAchievementItem[];
    events: WorkerKarmaEventItem[];
    feedback: CitizenFeedbackItem[];
  }>(await authFetch(`/api/civic-trust/admin/workers/${workerUserId}`));
}

export async function adjustAdminWorkerKarma(
  workerUserId: number,
  payload: { pointsDelta: number; reason: string; complaintId?: number | null; resolveEventId?: number | null }
) {
  return parseResponse<{ ok: boolean; summary: WorkerKarmaSummary }>(
    await authFetch(`/api/civic-trust/admin/workers/${workerUserId}/adjust`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

export async function resolveWorkerKarmaDispute(eventId: number, status: 'REVIEWED' | 'RESOLVED' = 'RESOLVED') {
  return parseResponse(
    await authFetch(`/api/civic-trust/admin/events/${eventId}/resolve-dispute`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    })
  );
}

export interface AdminAiAnalysisItem {
  id: number;
  complaintId: number | null;
  trackingCode: string | null;
  complaintTitle: string | null;
  modelDomain: string;
  modelName: string;
  modelVersion: string | null;
  status: string;
  predictedLabel: string | null;
  severityEstimate: string | null;
  confidenceScore: string | null;
  uncertaintyFlag: boolean;
  explanationText: string | null;
  humanOverrideLabel: string | null;
  createdAt: string;
}

export interface AdminFeedbackListItem {
  id: number;
  complaintId: number;
  trackingCode: string;
  complaintTitle: string;
  citizenName: string;
  workerName: string | null;
  rating: number;
  comment: string | null;
  createdAt: string;
}

export async function fetchAdminAiAnalyses() {
  return parseResponse<{ analyses: AdminAiAnalysisItem[] }>(
    await authFetch('/api/admin/ai-analyses')
  );
}

export async function fetchAdminFeedbackList() {
  return parseResponse<{ feedback: AdminFeedbackListItem[]; averageRating: number | null }>(
    await authFetch('/api/admin/feedback')
  );
}

export async function downloadAdminCsvExport(
  entity: 'complaints' | 'workers' | 'feedback' | 'audit' | 'waste'
) {
  const res = await authFetch(`/api/admin/export?entity=${encodeURIComponent(entity)}`);
  if (!res.ok) {
    let msg = i18n.t('ui.dynamic.csvExportFailed');
    try {
      const json = (await res.json()) as { error?: string; message?: string };
      msg = tApiError(i18n.t.bind(i18n), json.error, json.message || msg);
    } catch {
      // ignore non-JSON error
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `urbanpulse-${entity}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function fetchMyKarma() {
  return parseResponse<{
    karmaScore: number;
    achievements: string[];
    verifiedReportsCount: number;
    recoveryContributionsCount: number;
    transactions: Array<{
      id: number;
      txType: string;
      pointsDelta: number;
      ruleCode: string;
      reason: string;
      createdAt: string;
    }>;
  }>(await authFetch('/api/karma/me'));
}

export async function fetchKarmaRules() {
  return parseResponse<{
    rules: Array<{ code: string; points: number; label: string }>;
  }>(await authFetch('/api/karma/rules'));
}

export async function fetchNotifications() {
  return parseResponse<{
    notifications: Array<{
      id: number;
      title: string;
      message: string;
      category: string;
      linkPath: string | null;
      isRead: boolean;
      createdAt: string;
    }>;
  }>(await authFetch('/api/notifications'));
}

export async function markNotificationRead(id: number) {
  return parseResponse(await authFetch(`/api/notifications/${id}/read`, { method: 'PATCH' }));
}

export async function markAllNotificationsRead() {
  return parseResponse(await authFetch('/api/notifications/mark-all-read', { method: 'POST' }));
}
