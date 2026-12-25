export type UserRole = 'CITIZEN' | 'WORKER' | 'ADMINISTRATOR';

export const SUPPORTED_LANGUAGES = ['en', 'kn', 'hi', 'te', 'ta', 'ml'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export type ComplaintCategory =
  | 'GARBAGE'
  | 'POTHOLE_ROAD_DAMAGE'
  | 'BLOCKED_DRAINAGE'
  | 'WATERLOGGING'
  | 'OTHER';

export type PriorityLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ComplaintStatus =
  | 'SUBMITTED'
  | 'AI_ANALYSIS_PENDING'
  | 'AWAITING_ASSIGNMENT'
  | 'VERIFIED'
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'AWAITING_VERIFICATION'
  | 'RESOLVED'
  | 'CLOSED'
  | 'REJECTED'
  | 'ESCALATED';

export const WASTE_MODEL_CLASSES = [
  'ORGANIC',
  'PLASTIC',
  'PAPER',
  'METAL',
  'GLASS',
  'TEXTILE',
  'E_WASTE',
  'RESIDUAL',
] as const;

export type WasteMaterialClass = (typeof WASTE_MODEL_CLASSES)[number];

export type RecoveryPathway =
  | 'REUSABLE'
  | 'RECYCLABLE'
  | 'COMPOSTABLE'
  | 'RESIDUAL'
  | 'HAZARDOUS_SPECIAL_HANDLING'
  | 'NEEDS_REVIEW';

export type WasteStage =
  | 'IDENTIFIED'
  | 'CLASSIFIED'
  | 'PATHWAY_SELECTED'
  | 'FACILITY_MATCHED'
  | 'COLLECTION_ASSIGNED'
  | 'COLLECTED'
  | 'TRANSPORTED'
  | 'DELIVERY_SUBMITTED'
  | 'RECEIPT_CONFIRMED'
  | 'RECOVERY_CONFIRMED';

export type VerificationOutcome =
  | 'PENDING'
  | 'APPROVED'
  | 'MORE_EVIDENCE_REQUESTED'
  | 'REJECTED';

export type AiAnalysisStatus =
  | 'COMPLETED'
  | 'UNCERTAIN'
  | 'MODEL_NOT_AVAILABLE'
  | 'FAILED';

export type AiModelDomain =
  | 'CIVIC_ISSUE_DETECTION'
  | 'WASTE_CLASSIFICATION'
  | 'EVIDENCE_QUALITY';

export type FacilityStatus =
  | 'ACTIVE'
  | 'LIMITED_CAPACITY'
  | 'MAINTENANCE'
  | 'OFFLINE';

export interface CitizenProfileSummary {
  wardOrZone: string | null;
  preferredCity: string | null;
  karmaScore: number;
  verifiedReportsCount: number;
  recoveryContributionsCount: number;
  achievements: string[];
}

export interface WorkerProfileSummary {
  employeeId: string;
  departmentId: number;
  departmentName: string;
  assignedArea: string;
  specialization: string | null;
  isAvailable: boolean;
  karmaScore: number | null;
  karmaBadge: string | null;
}

export interface AuthUserProfile {
  id: number;
  email: string;
  fullName: string;
  phone: string | null;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
  firebaseLinked: boolean;
  hasPassword: boolean;
  preferredLanguage?: SupportedLanguage;
  createdAt: string;
  citizenProfile: CitizenProfileSummary | null;
  workerProfile: WorkerProfileSummary | null;
}

export type AiServiceHealthState =
  | 'AVAILABLE'
  | 'CONFIGURED'
  | 'MODEL_NOT_AVAILABLE'
  | 'DEGRADED'
  | 'ERROR';

export interface ModelAvailabilityEntry {
  domain: AiModelDomain;
  modelName: string;
  status: 'AVAILABLE' | 'MODEL_NOT_AVAILABLE';
  healthState?: AiServiceHealthState;
  configured?: boolean;
  reachable?: boolean;
  targetClasses: readonly string[];
  manualFallbackRequired: boolean;
  reason: string;
}

export interface SystemReadinessResponse {
  stage: string;
  schemaTableCount?: number;
  database: {
    configured: boolean;
    mode: 'local' | 'cloudsql';
    configSource?: 'sql_vars' | 'database_url' | 'none';
    localhostDisallowed?: boolean;
    invalidConfigReason?: string | null;
    connectionVerified: boolean | null;
    isUnixSocket: boolean;
    sslMode: 'disabled' | 'required' | 'required-no-verify';
    missingVars: string[];
  };
  auth: {
    verificationMode: string;
    jwtSecretConfigured: boolean;
    jwtExpiresIn: string;
    emailServiceConfigured: boolean;
    firebaseProjectId: string;
    firebaseServerVerifierReady: boolean;
    googleAuthClientConfigured: boolean;
  };
  models: ModelAvailabilityEntry[];
  geminiConfigured: boolean;
}
