import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// ==============================================================================
// Enums (PostgreSQL native enums)
// ==============================================================================

export const userRoleEnum = pgEnum('user_role', [
  'CITIZEN',
  'WORKER',
  'ADMINISTRATOR',
]);

export const complaintCategoryEnum = pgEnum('complaint_category', [
  'GARBAGE',
  'POTHOLE_ROAD_DAMAGE',
  'BLOCKED_DRAINAGE',
  'WATERLOGGING',
  'OTHER',
]);

export const priorityLevelEnum = pgEnum('priority_level', [
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
]);

export const complaintStatusEnum = pgEnum('complaint_status', [
  'SUBMITTED',
  'AI_ANALYSIS_PENDING',
  'AWAITING_ASSIGNMENT',
  'VERIFIED',
  'ASSIGNED',
  'IN_PROGRESS',
  'AWAITING_VERIFICATION',
  'RESOLVED',
  'CLOSED',
  'REJECTED',
  'ESCALATED',
]);

/**
 * Strictly 8 AI-supported MobileNetV3-Small waste material classes.
 * Manual OTHER is intentionally excluded from this enum and NEVER treated as an AI class
 * or automatically matched to a recovery facility.
 */
export const wasteMaterialClassEnum = pgEnum('waste_material_class', [
  'ORGANIC',
  'PLASTIC',
  'PAPER',
  'METAL',
  'GLASS',
  'TEXTILE',
  'E_WASTE',
  'RESIDUAL',
]);

export const recoveryPathwayEnum = pgEnum('recovery_pathway', [
  'REUSABLE',
  'RECYCLABLE',
  'COMPOSTABLE',
  'RESIDUAL',
  'HAZARDOUS_SPECIAL_HANDLING',
  'NEEDS_REVIEW',
]);

export const wasteStageEnum = pgEnum('waste_stage', [
  'IDENTIFIED',
  'CLASSIFIED',
  'PATHWAY_SELECTED',
  'FACILITY_MATCHED',
  'COLLECTION_ASSIGNED',
  'COLLECTED',
  'TRANSPORTED',
  'DELIVERY_SUBMITTED',
  'RECEIPT_CONFIRMED',
  'RECOVERY_CONFIRMED',
]);

export const verificationOutcomeEnum = pgEnum('verification_outcome', [
  'PENDING',
  'APPROVED',
  'MORE_EVIDENCE_REQUESTED',
  'REJECTED',
]);

export const aiAnalysisStatusEnum = pgEnum('ai_analysis_status', [
  'COMPLETED',
  'UNCERTAIN',
  'MODEL_NOT_AVAILABLE',
  'FAILED',
]);

export const aiModelDomainEnum = pgEnum('ai_model_domain', [
  'CIVIC_ISSUE_DETECTION',
  'WASTE_CLASSIFICATION',
  'EVIDENCE_QUALITY',
]);

export const facilityStatusEnum = pgEnum('facility_status', [
  'ACTIVE',
  'LIMITED_CAPACITY',
  'MAINTENANCE',
  'OFFLINE',
]);

export const karmaTxTypeEnum = pgEnum('karma_tx_type', [
  'EARNED',
  'DEDUCTION',
  'REVERSAL',
]);

export const roadImpactSeverityEnum = pgEnum('road_impact_severity', [
  'MINOR',
  'MODERATE',
  'SEVERE',
]);

export const roadImpactRideStatusEnum = pgEnum('road_impact_ride_status', [
  'ACTIVE',
  'PAUSED',
  'COMPLETED',
  'INTERRUPTED',
]);

export const roadImpactConfirmationEnum = pgEnum('road_impact_confirmation', [
  'PENDING',
  'CONFIRMED',
  'FALSE_DETECTION',
  'CONVERTED_TO_COMPLAINT',
]);

// ==============================================================================
// 1. Identity, Roles & Departments
// ==============================================================================

export const departments = pgTable(
  'departments',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    description: text('description'),
    defaultSlaHours: integer('default_sla_hours').notNull().default(24),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('departments_active_idx').on(t.isActive)]
);

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    firebaseUid: text('firebase_uid').unique(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull().default(''),
    tokenVersion: integer('token_version').notNull().default(0),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    role: userRoleEnum('role').notNull().default('CITIZEN'),
    isActive: boolean('is_active').notNull().default(true),
    emailVerified: boolean('email_verified').notNull().default(false),
    preferredLanguage: text('preferred_language').notNull().default('en'),
    roleApprovedByUserId: integer('role_approved_by_user_id'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('users_role_idx').on(t.role),
    index('users_active_idx').on(t.isActive),
  ]
);

export const citizenProfiles = pgTable(
  'citizen_profiles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    wardOrZone: text('ward_or_zone'),
    preferredCity: text('preferred_city'),
    karmaScore: integer('karma_score').notNull().default(0),
    verifiedReportsCount: integer('verified_reports_count').notNull().default(0),
    recoveryContributionsCount: integer('recovery_contributions_count').notNull().default(0),
    achievements: jsonb('achievements').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('citizen_profiles_karma_idx').on(t.karmaScore)]
);

export const workerProfiles = pgTable(
  'worker_profiles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    employeeId: text('employee_id').notNull().unique(),
    departmentId: integer('department_id')
      .notNull()
      .references(() => departments.id, { onDelete: 'restrict' }),
    assignedArea: text('assigned_area').notNull(),
    specialization: text('specialization'),
    isAvailable: boolean('is_available').notNull().default(true),
    karmaScore: numeric('karma_score', { precision: 5, scale: 2 }),
    karmaBadge: text('karma_badge'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('worker_profiles_dept_idx').on(t.departmentId),
    index('worker_profiles_available_idx').on(t.isAvailable),
    index('worker_profiles_karma_idx').on(t.karmaScore),
  ]
);

// ==============================================================================
// 2. Configurable SLA Policies
// ==============================================================================

export const slaPolicies = pgTable(
  'sla_policies',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    category: complaintCategoryEnum('category').notNull(),
    priority: priorityLevelEnum('priority').notNull(),
    targetHours: integer('target_hours').notNull().default(24),
    warningThresholdPercent: integer('warning_threshold_percent').notNull().default(75),
    autoEscalateOnBreach: boolean('auto_escalate_on_breach').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('sla_policies_cat_prio_uq').on(t.category, t.priority),
    check('sla_target_hours_positive', sql`${t.targetHours} > 0`),
  ]
);

// ==============================================================================
// 3. Civic Complaints & Tracking
// ==============================================================================

export const complaints = pgTable(
  'complaints',
  {
    id: serial('id').primaryKey(),
    trackingCode: text('tracking_code').notNull().unique(),
    idempotencyKey: text('idempotency_key').unique(),
    reporterUserId: integer('reporter_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    parentComplaintId: integer('parent_complaint_id'),
    isDrainageFollowUp: boolean('is_drainage_follow_up').notNull().default(false),
    requiresFollowUpTransport: boolean('requires_follow_up_transport').notNull().default(false),
    category: complaintCategoryEnum('category').notNull(),
    customCategoryLabel: text('custom_category_label'),
    title: text('title').notNull(),
    description: text('description').notNull(),
    priority: priorityLevelEnum('priority').notNull().default('MEDIUM'),
    priorityFactors: jsonb('priority_factors').$type<string[]>().notNull().default([]),
    status: complaintStatusEnum('status').notNull().default('SUBMITTED'),
    assignedDepartmentId: integer('assigned_department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    addressText: text('address_text'),
    wardOrZone: text('ward_or_zone'),
    locationSource: text('location_source').notNull().default('MANUAL_MAP'),
    slaDeadlineAt: timestamp('sla_deadline_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    reportedAt: timestamp('reported_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('complaints_reporter_idx').on(t.reporterUserId),
    index('complaints_status_idx').on(t.status),
    index('complaints_category_idx').on(t.category),
    index('complaints_priority_idx').on(t.priority),
    index('complaints_dept_idx').on(t.assignedDepartmentId),
    index('complaints_sla_deadline_idx').on(t.slaDeadlineAt),
    index('complaints_parent_idx').on(t.parentComplaintId),
    index('complaints_geo_idx').on(t.latitude, t.longitude),
  ]
);

export const complaintImages = pgTable(
  'complaint_images',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    uploadedByUserId: integer('uploaded_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    imageRole: text('image_role').notNull(), // 'BEFORE' | 'AFTER' | 'ADDITIONAL' | 'DELIVERY_PROOF'
    storageKey: text('storage_key').notNull(),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256Hash: text('sha256_hash'),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('complaint_images_complaint_idx').on(t.complaintId),
    check('complaint_images_size_positive', sql`${t.sizeBytes} > 0`),
  ]
);

export const complaintAssignments = pgTable(
  'complaint_assignments',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    workerUserId: integer('worker_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    assignedByUserId: integer('assigned_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    isActive: boolean('is_active').notNull().default(true),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    notes: text('notes'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
    unassignedAt: timestamp('unassigned_at', { withTimezone: true }),
  },
  (t) => [
    index('complaint_assignments_complaint_idx').on(t.complaintId),
    index('complaint_assignments_worker_active_idx').on(t.workerUserId, t.isActive),
  ]
);

export const complaintStatusHistory = pgTable(
  'complaint_status_history',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    fromStatus: complaintStatusEnum('from_status'),
    toStatus: complaintStatusEnum('to_status').notNull(),
    changedByUserId: integer('changed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('complaint_status_history_complaint_idx').on(t.complaintId)]
);

// ==============================================================================
// 4. AI Analysis & Verification Records (Honest Model-Availability Semantics)
// ==============================================================================

export const aiAnalysisRecords = pgTable(
  'ai_analysis_records',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id').references(() => complaints.id, {
      onDelete: 'cascade',
    }),
    imageId: integer('image_id').references(() => complaintImages.id, {
      onDelete: 'set null',
    }),
    modelDomain: aiModelDomainEnum('model_domain').notNull(),
    modelName: text('model_name').notNull(),
    modelVersion: text('model_version'),
    status: aiAnalysisStatusEnum('status').notNull(), // Never fabricate COMPLETED when absent
    predictedLabel: text('predicted_label'),
    severityEstimate: text('severity_estimate'), // 'LOW' | 'MEDIUM' | 'HIGH' | null
    confidenceScore: numeric('confidence_score', { precision: 5, scale: 4 }), // NULL when model unavailable
    uncertaintyFlag: boolean('uncertainty_flag').notNull().default(false),
    explanationText: text('explanation_text'),
    rawOutputJson: jsonb('raw_output_json').$type<Record<string, unknown>>(),
    humanOverrideLabel: text('human_override_label'),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('ai_analysis_complaint_idx').on(t.complaintId),
    index('ai_analysis_domain_status_idx').on(t.modelDomain, t.status),
  ]
);

export const verificationRecords = pgTable(
  'verification_records',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    beforeImageId: integer('before_image_id').references(() => complaintImages.id, {
      onDelete: 'set null',
    }),
    afterImageId: integer('after_image_id').references(() => complaintImages.id, {
      onDelete: 'set null',
    }),
    workerNotes: text('worker_notes'),
    qualityFlags: jsonb('quality_flags').$type<string[]>().notNull().default([]),
    blurMetric: numeric('blur_metric', { precision: 8, scale: 3 }),
    brightnessMetric: numeric('brightness_metric', { precision: 8, scale: 3 }),
    similarityMetric: numeric('similarity_metric', { precision: 5, scale: 4 }),
    flaggedForHumanReview: boolean('flagged_for_human_review').notNull().default(false),
    outcome: verificationOutcomeEnum('outcome').notNull().default('PENDING'),
    reviewerUserId: integer('reviewer_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewReason: text('review_reason'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('verification_records_complaint_idx').on(t.complaintId),
    index('verification_records_outcome_idx').on(t.outcome),
  ]
);

// ==============================================================================
// 5. SLA Tracking & Escalation Relay
// ==============================================================================

export const slaRecords = pgTable(
  'sla_records',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .unique()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    policyId: integer('policy_id').references(() => slaPolicies.id, {
      onDelete: 'set null',
    }),
    targetHours: integer('target_hours').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    breachedAt: timestamp('breached_at', { withTimezone: true }),
    isBreached: boolean('is_breached').notNull().default(false),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    metSla: boolean('met_sla'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('sla_records_due_idx').on(t.dueAt),
    index('sla_records_breached_idx').on(t.isBreached),
  ]
);

export const escalationRecords = pgTable(
  'escalation_records',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    escalationLevel: integer('escalation_level').notNull().default(1),
    reason: text('reason').notNull(),
    escalatedByUserId: integer('escalated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    escalatedToDepartmentId: integer('escalated_to_department_id').references(
      () => departments.id,
      { onDelete: 'set null' }
    ),
    resolvedNote: text('resolved_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('escalation_records_complaint_idx').on(t.complaintId)]
);

// ==============================================================================
// 6. Waste Classification, Recovery Facilities & End-to-End Waste Tracking
// ==============================================================================

export const recoveryFacilities = pgTable(
  'recovery_facilities',
  {
    id: serial('id').primaryKey(),
    facilityCode: text('facility_code').notNull().unique(),
    name: text('name').notNull(),
    facilityType: text('facility_type').notNull(),
    address: text('address').notNull(),
    city: text('city'),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    acceptedMaterials: jsonb('accepted_materials').$type<string[]>().notNull().default([]),
    acceptedPathways: jsonb('accepted_pathways').$type<string[]>().notNull().default([]),
    capacityTonsPerDay: numeric('capacity_tons_per_day', { precision: 10, scale: 2 }).notNull(),
    availableCapacityTons: numeric('available_capacity_tons', { precision: 10, scale: 2 }).notNull(),
    processingCapability: text('processing_capability').notNull(),
    specialHandlingAuthorized: boolean('special_handling_authorized').notNull().default(false),
    eWasteAuthorized: boolean('e_waste_authorized').notNull().default(false),
    operatingStatus: facilityStatusEnum('operating_status').notNull().default('ACTIVE'),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    contactEmail: text('contact_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('recovery_facilities_status_idx').on(t.operatingStatus),
    index('recovery_facilities_geo_idx').on(t.latitude, t.longitude),
    check('recovery_facilities_capacity_positive', sql`${t.capacityTonsPerDay} > 0`),
    check(
      'recovery_facilities_available_range',
      sql`${t.availableCapacityTons} >= 0 AND ${t.availableCapacityTons} <= ${t.capacityTonsPerDay}`
    ),
    check('recovery_facilities_lat_range', sql`${t.latitude} >= -90 AND ${t.latitude} <= 90`),
    check('recovery_facilities_lng_range', sql`${t.longitude} >= -180 AND ${t.longitude} <= 180`),
  ]
);

export const wasteRecords = pgTable(
  'waste_records',
  {
    id: serial('id').primaryKey(),
    wasteCode: text('waste_code').notNull().unique(),
    sourceComplaintId: integer('source_complaint_id').references(() => complaints.id, {
      onDelete: 'set null',
    }),
    reportedByUserId: integer('reported_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /**
     * NULL when the user selects manual OTHER.
     * Ensures OTHER is never stored as one of the 8 MobileNetV3-Small model classes.
     */
    materialClass: wasteMaterialClassEnum('material_class'),
    isManualOther: boolean('is_manual_other').notNull().default(false),
    manualOtherDescription: text('manual_other_description'),
    recoveryPathway: recoveryPathwayEnum('recovery_pathway').notNull().default('NEEDS_REVIEW'),
    pathwayRationale: text('pathway_rationale'),
    contaminationWarning: boolean('contamination_warning').notNull().default(false),
    contaminationNotes: text('contamination_notes'),
    estimatedWeightKg: numeric('estimated_weight_kg', { precision: 10, scale: 2 }),
    collectionLatitude: doublePrecision('collection_latitude').notNull(),
    collectionLongitude: doublePrecision('collection_longitude').notNull(),
    currentStage: wasteStageEnum('current_stage').notNull().default('IDENTIFIED'),
    matchedFacilityId: integer('matched_facility_id').references(() => recoveryFacilities.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('waste_records_complaint_idx').on(t.sourceComplaintId),
    index('waste_records_stage_idx').on(t.currentStage),
    index('waste_records_material_idx').on(t.materialClass),
    check(
      'waste_other_excludes_ai_class',
      sql`(${t.isManualOther} = false) OR (${t.materialClass} IS NULL AND ${t.manualOtherDescription} IS NOT NULL)`
    ),
  ]
);

export const wasteClassificationRecords = pgTable(
  'waste_classification_records',
  {
    id: serial('id').primaryKey(),
    wasteRecordId: integer('waste_record_id')
      .notNull()
      .references(() => wasteRecords.id, { onDelete: 'cascade' }),
    modelName: text('model_name').notNull().default('mobilenet_v3_small'),
    modelVersion: text('model_version'),
    analysisStatus: aiAnalysisStatusEnum('analysis_status').notNull(),
    predictedClass: wasteMaterialClassEnum('predicted_class'),
    confidenceScore: numeric('confidence_score', { precision: 5, scale: 4 }),
    uncertaintyFlag: boolean('uncertainty_flag').notNull().default(false),
    classProbabilities: jsonb('class_probabilities').$type<Record<string, number>>(),
    userCorrectedClass: wasteMaterialClassEnum('user_corrected_class'),
    userMarkedOther: boolean('user_marked_other').notNull().default(false),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('waste_classification_waste_idx').on(t.wasteRecordId)]
);

export const facilityMatches = pgTable(
  'facility_matches',
  {
    id: serial('id').primaryKey(),
    wasteRecordId: integer('waste_record_id')
      .notNull()
      .references(() => wasteRecords.id, { onDelete: 'cascade' }),
    facilityId: integer('facility_id')
      .notNull()
      .references(() => recoveryFacilities.id, { onDelete: 'cascade' }),
    rank: integer('rank').notNull(),
    isRecommended: boolean('is_recommended').notNull().default(false),
    isEligible: boolean('is_eligible').notNull(),
    distanceKm: numeric('distance_km', { precision: 8, scale: 2 }),
    suitabilityReasons: jsonb('suitability_reasons').$type<string[]>().notNull().default([]),
    rejectionReasons: jsonb('rejection_reasons').$type<string[]>().notNull().default([]),
    selectedByUserId: integer('selected_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('facility_matches_waste_idx').on(t.wasteRecordId)]
);

export const wasteCollectionTasks = pgTable(
  'waste_collection_tasks',
  {
    id: serial('id').primaryKey(),
    wasteRecordId: integer('waste_record_id')
      .notNull()
      .references(() => wasteRecords.id, { onDelete: 'cascade' }),
    assignedWorkerUserId: integer('assigned_worker_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    assignedByUserId: integer('assigned_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('ASSIGNED'), // 'ASSIGNED' | 'COLLECTED' | 'CANCELLED'
    collectedWeightKg: numeric('collected_weight_kg', { precision: 10, scale: 2 }),
    collectionNotes: text('collection_notes'),
    collectedAt: timestamp('collected_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('waste_collection_tasks_waste_idx').on(t.wasteRecordId)]
);

export const wasteTransportRecords = pgTable(
  'waste_transport_records',
  {
    id: serial('id').primaryKey(),
    wasteRecordId: integer('waste_record_id')
      .notNull()
      .references(() => wasteRecords.id, { onDelete: 'cascade' }),
    collectionTaskId: integer('collection_task_id').references(() => wasteCollectionTasks.id, {
      onDelete: 'set null',
    }),
    carrierWorkerUserId: integer('carrier_worker_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    vehicleRef: text('vehicle_ref'),
    status: text('status').notNull().default('IN_TRANSIT'), // 'IN_TRANSIT' | 'ARRIVED' | 'DELAYED'
    departedAt: timestamp('departed_at', { withTimezone: true }),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('waste_transport_waste_idx').on(t.wasteRecordId)]
);

export const wasteDeliveryRecords = pgTable(
  'waste_delivery_records',
  {
    id: serial('id').primaryKey(),
    wasteRecordId: integer('waste_record_id')
      .notNull()
      .references(() => wasteRecords.id, { onDelete: 'cascade' }),
    destinationFacilityId: integer('destination_facility_id')
      .notNull()
      .references(() => recoveryFacilities.id, { onDelete: 'restrict' }),
    submittedByWorkerUserId: integer('submitted_by_worker_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    proofImageId: integer('proof_image_id').references(() => complaintImages.id, {
      onDelete: 'set null',
    }),
    deliveredWeightKg: numeric('delivered_weight_kg', { precision: 10, scale: 2 }),
    deliveryNotes: text('delivery_notes'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('waste_delivery_waste_idx').on(t.wasteRecordId)]
);

export const facilityReceipts = pgTable(
  'facility_receipts',
  {
    id: serial('id').primaryKey(),
    wasteRecordId: integer('waste_record_id')
      .notNull()
      .references(() => wasteRecords.id, { onDelete: 'cascade' }),
    deliveryRecordId: integer('delivery_record_id').references(() => wasteDeliveryRecords.id, {
      onDelete: 'set null',
    }),
    facilityId: integer('facility_id')
      .notNull()
      .references(() => recoveryFacilities.id, { onDelete: 'restrict' }),
    confirmedByUserId: integer('confirmed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    receiptNumber: text('receipt_number').notNull().unique(),
    receivedWeightKg: numeric('received_weight_kg', { precision: 10, scale: 2 }),
    processingStatus: text('processing_status').notNull().default('RECEIPT_CONFIRMED'),
    receiptNotes: text('receipt_notes'),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    recoveryConfirmedAt: timestamp('recovery_confirmed_at', { withTimezone: true }),
  },
  (t) => [index('facility_receipts_waste_idx').on(t.wasteRecordId)]
);

// ==============================================================================
// 7. KarmaScore, Worker Performance, Notifications & Audit Trail
// ==============================================================================

export const karmaTransactions = pgTable(
  'karma_transactions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    txType: karmaTxTypeEnum('tx_type').notNull(),
    pointsDelta: integer('points_delta').notNull(),
    ruleCode: text('rule_code').notNull(),
    referenceKey: text('reference_key').notNull().unique(), // Prevents duplicate point awards
    complaintId: integer('complaint_id').references(() => complaints.id, {
      onDelete: 'set null',
    }),
    wasteRecordId: integer('waste_record_id').references(() => wasteRecords.id, {
      onDelete: 'set null',
    }),
    reason: text('reason').notNull(),
    approvedByUserId: integer('approved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('karma_transactions_user_idx').on(t.userId)]
);

export const workerPerformanceRecords = pgTable(
  'worker_performance_records',
  {
    id: serial('id').primaryKey(),
    workerUserId: integer('worker_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    tasksCompleted: integer('tasks_completed').notNull().default(0),
    tasksOverdue: integer('tasks_overdue').notNull().default(0),
    reopenedTasks: integer('reopened_tasks').notNull().default(0),
    avgResolutionHours: numeric('avg_resolution_hours', { precision: 8, scale: 2 }),
    slaCompliancePercent: numeric('sla_compliance_percent', { precision: 5, scale: 2 }),
    verificationSuccessPercent: numeric('verification_success_percent', { precision: 5, scale: 2 }),
    computedScore: numeric('computed_score', { precision: 5, scale: 2 }),
    adminReviewNotes: text('admin_review_notes'),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('worker_performance_worker_idx').on(t.workerUserId)]
);

export const complaintFeedback = pgTable(
  'complaint_feedback',
  {
    id: serial('id').primaryKey(),
    complaintId: integer('complaint_id')
      .notNull()
      .unique()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    citizenUserId: integer('citizen_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workerUserId: integer('worker_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    rating: integer('rating').notNull(),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('complaint_feedback_worker_idx').on(t.workerUserId),
    index('complaint_feedback_citizen_idx').on(t.citizenUserId),
    check('complaint_feedback_rating_range', sql`${t.rating} >= 1 AND ${t.rating} <= 5`),
  ]
);

export const workerKarmaEvents = pgTable(
  'worker_karma_events',
  {
    id: serial('id').primaryKey(),
    workerUserId: integer('worker_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    pointsDelta: numeric('points_delta', { precision: 6, scale: 2 }).notNull(),
    scoreAfter: numeric('score_after', { precision: 5, scale: 2 }),
    referenceKey: text('reference_key').unique(),
    complaintId: integer('complaint_id').references(() => complaints.id, {
      onDelete: 'set null',
    }),
    verificationId: integer('verification_id').references(() => verificationRecords.id, {
      onDelete: 'set null',
    }),
    feedbackId: integer('feedback_id').references(() => complaintFeedback.id, {
      onDelete: 'set null',
    }),
    reason: text('reason').notNull(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    isAdminAdjustment: boolean('is_admin_adjustment').notNull().default(false),
    disputeStatus: text('dispute_status'),
    disputeNote: text('dispute_note'),
    disputedAt: timestamp('disputed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('worker_karma_events_worker_idx').on(t.workerUserId),
    index('worker_karma_events_complaint_idx').on(t.complaintId),
    index('worker_karma_events_created_idx').on(t.createdAt),
  ]
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    category: text('category').notNull(),
    linkPath: text('link_path'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('notifications_user_read_idx').on(t.userId, t.isRead)]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorRole: userRoleEnum('actor_role'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('audit_logs_actor_idx').on(t.actorUserId),
    index('audit_logs_entity_idx').on(t.entityType, t.entityId),
    index('audit_logs_created_idx').on(t.createdAt),
  ]
);

// ==============================================================================
// 8. Native Auth Sessions & Password Reset Verification Tokens
// ==============================================================================

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: serial('id').primaryKey(),
    jti: text('jti').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('auth_sessions_user_idx').on(t.userId),
    index('auth_sessions_expires_idx').on(t.expiresAt),
  ]
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    requestedIp: text('requested_ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('password_reset_tokens_user_idx').on(t.userId),
    index('password_reset_tokens_expires_idx').on(t.expiresAt),
  ]
);

// ==============================================================================
// 9. Road Impact Tracker (Real Smartphone Sensors & Accountability Reports)
// ==============================================================================

export const roadImpactCostRules = pgTable('road_impact_cost_rules', {
  id: serial('id').primaryKey(),
  ruleKey: text('rule_key').notNull().unique().default('DEFAULT'),
  minorCostInr: numeric('minor_cost_inr', { precision: 8, scale: 2 }).notNull().default('10.00'),
  moderateCostInr: numeric('moderate_cost_inr', { precision: 8, scale: 2 }).notNull().default('50.00'),
  severeCostInr: numeric('severe_cost_inr', { precision: 8, scale: 2 }).notNull().default('200.00'),
  poorRoadStretchCostInr: numeric('poor_road_stretch_cost_inr', { precision: 8, scale: 2 })
    .notNull()
    .default('250.00'),
  minorThresholdMs2: numeric('minor_threshold_ms2', { precision: 6, scale: 2 })
    .notNull()
    .default('4.50'),
  moderateThresholdMs2: numeric('moderate_threshold_ms2', { precision: 6, scale: 2 })
    .notNull()
    .default('8.50'),
  severeThresholdMs2: numeric('severe_threshold_ms2', { precision: 6, scale: 2 })
    .notNull()
    .default('13.50'),
  cooldownMs: integer('cooldown_ms').notNull().default(1200),
  poorAccuracyMeters: integer('poor_accuracy_meters').notNull().default(35),
  poorStretchMinImpacts: integer('poor_stretch_min_impacts').notNull().default(5),
  poorStretchRadiusMeters: integer('poor_stretch_radius_meters').notNull().default(250),
  disclaimer: text('disclaimer')
    .notNull()
    .default(
      'Illustrative road impact estimate. Not an official government compensation rate or guaranteed reimbursement.'
    ),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export interface RoadImpactRoutePoint {
  lat: number;
  lng: number;
  ts: number;
  acc: number | null;
  spd: number | null;
}

export const roadImpactRides = pgTable(
  'road_impact_rides',
  {
    id: serial('id').primaryKey(),
    rideCode: text('ride_code').notNull().unique(),
    idempotencyKey: text('idempotency_key').unique(),
    citizenUserId: integer('citizen_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: roadImpactRideStatusEnum('status').notNull().default('ACTIVE'),
    isTestMode: boolean('is_test_mode').notNull().default(false),
    isSimulationMode: boolean('is_simulation_mode').notNull().default(false),
    simulationScenario: text('simulation_scenario'),
    title: text('title'),
    notes: text('notes'),
    routeConsent: boolean('route_consent').notNull().default(false),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    distanceMeters: doublePrecision('distance_meters').notNull().default(0),
    baselineMagnitudeMs2: numeric('baseline_magnitude_ms2', { precision: 6, scale: 3 })
      .notNull()
      .default('9.810'),
    baselineNoiseStdMs2: numeric('baseline_noise_std_ms2', { precision: 6, scale: 3 })
      .notNull()
      .default('0.200'),
    calibrationSamples: integer('calibration_samples').notNull().default(0),
    minorThresholdMs2: numeric('minor_threshold_ms2', { precision: 6, scale: 3 })
      .notNull()
      .default('4.500'),
    moderateThresholdMs2: numeric('moderate_threshold_ms2', { precision: 6, scale: 3 })
      .notNull()
      .default('8.500'),
    severeThresholdMs2: numeric('severe_threshold_ms2', { precision: 6, scale: 3 })
      .notNull()
      .default('13.500'),
    cooldownMs: integer('cooldown_ms').notNull().default(1200),
    minorCount: integer('minor_count').notNull().default(0),
    moderateCount: integer('moderate_count').notNull().default(0),
    severeCount: integer('severe_count').notNull().default(0),
    totalImpacts: integer('total_impacts').notNull().default(0),
    poorStretchDetected: boolean('poor_stretch_detected').notNull().default(false),
    includePoorStretchCost: boolean('include_poor_stretch_cost').notNull().default(false),
    minorUnitCostInr: numeric('minor_unit_cost_inr', { precision: 8, scale: 2 })
      .notNull()
      .default('10.00'),
    moderateUnitCostInr: numeric('moderate_unit_cost_inr', { precision: 8, scale: 2 })
      .notNull()
      .default('50.00'),
    severeUnitCostInr: numeric('severe_unit_cost_inr', { precision: 8, scale: 2 })
      .notNull()
      .default('200.00'),
    poorStretchUnitCostInr: numeric('poor_stretch_unit_cost_inr', { precision: 8, scale: 2 })
      .notNull()
      .default('250.00'),
    estimatedCostInr: numeric('estimated_cost_inr', { precision: 10, scale: 2 })
      .notNull()
      .default('0.00'),
    gpsRouteJson: jsonb('gps_route_json').$type<RoadImpactRoutePoint[] | null>(),
    deviceInfo: text('device_info'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('road_impact_rides_citizen_idx').on(t.citizenUserId),
    index('road_impact_rides_status_idx').on(t.status),
    index('road_impact_rides_test_mode_idx').on(t.isTestMode),
    index('road_impact_rides_sim_mode_idx').on(t.isSimulationMode),
    index('road_impact_rides_started_idx').on(t.startedAt),
    check('road_impact_rides_duration_nonneg', sql`${t.durationSeconds} >= 0`),
    check('road_impact_rides_distance_nonneg', sql`${t.distanceMeters} >= 0`),
    check('road_impact_rides_cost_nonneg', sql`${t.estimatedCostInr} >= 0`),
  ]
);

export const roadImpactEvents = pgTable(
  'road_impact_events',
  {
    id: serial('id').primaryKey(),
    rideId: integer('ride_id')
      .notNull()
      .references(() => roadImpactRides.id, { onDelete: 'cascade' }),
    citizenUserId: integer('citizen_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventCode: text('event_code').notNull().unique(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    gpsAccuracyMeters: doublePrecision('gps_accuracy_meters'),
    locationApproximate: boolean('location_approximate').notNull().default(false),
    speedMps: doublePrecision('speed_mps'),
    roadSegment: text('road_segment'),
    rawPeakMs2: numeric('raw_peak_ms2', { precision: 7, scale: 3 }).notNull(),
    deltaMs2: numeric('delta_ms2', { precision: 7, scale: 3 }).notNull(),
    severity: roadImpactSeverityEnum('severity').notNull(),
    confirmationStatus: roadImpactConfirmationEnum('confirmation_status')
      .notNull()
      .default('PENDING'),
    estimatedCostInr: numeric('estimated_cost_inr', { precision: 8, scale: 2 })
      .notNull()
      .default('0.00'),
    linkedComplaintId: integer('linked_complaint_id').references(() => complaints.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('road_impact_events_ride_idx').on(t.rideId),
    index('road_impact_events_citizen_idx').on(t.citizenUserId),
    index('road_impact_events_geo_idx').on(t.latitude, t.longitude),
    index('road_impact_events_severity_idx').on(t.severity),
    index('road_impact_events_status_idx').on(t.confirmationStatus),
    check('road_impact_events_delta_positive', sql`${t.deltaMs2} > 0`),
    check('road_impact_events_cost_nonneg', sql`${t.estimatedCostInr} >= 0`),
    check(
      'road_impact_events_lat_range',
      sql`${t.latitude} IS NULL OR (${t.latitude} >= -90 AND ${t.latitude} <= 90)`
    ),
    check(
      'road_impact_events_lng_range',
      sql`${t.longitude} IS NULL OR (${t.longitude} >= -180 AND ${t.longitude} <= 180)`
    ),
  ]
);


