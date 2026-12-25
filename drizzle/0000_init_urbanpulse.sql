-- ==============================================================================
-- UrbanPulse AI — Stage 1 Initial PostgreSQL Migration (0000_init_urbanpulse.sql)
-- Compatible with local PostgreSQL 15+ and Google Cloud SQL for PostgreSQL.
-- Generated manually to match src/db/schema.ts. Run via `npm run db:migrate`
-- or `psql -f drizzle/0000_init_urbanpulse.sql`.
-- ==============================================================================

CREATE TYPE "public"."user_role" AS ENUM ('CITIZEN', 'WORKER', 'ADMINISTRATOR');
CREATE TYPE "public"."complaint_category" AS ENUM ('GARBAGE', 'POTHOLE_ROAD_DAMAGE', 'BLOCKED_DRAINAGE', 'WATERLOGGING', 'OTHER');
CREATE TYPE "public"."priority_level" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE "public"."complaint_status" AS ENUM (
  'SUBMITTED', 'AI_ANALYSIS_PENDING', 'AWAITING_ASSIGNMENT', 'ASSIGNED',
  'IN_PROGRESS', 'AWAITING_VERIFICATION', 'RESOLVED', 'REJECTED', 'ESCALATED'
);
-- Strictly 8 AI-supported MobileNetV3-Small waste classes (manual OTHER excluded)
CREATE TYPE "public"."waste_material_class" AS ENUM (
  'ORGANIC', 'PLASTIC', 'PAPER', 'METAL', 'GLASS', 'TEXTILE', 'E_WASTE', 'RESIDUAL'
);
CREATE TYPE "public"."recovery_pathway" AS ENUM (
  'REUSABLE', 'RECYCLABLE', 'COMPOSTABLE', 'RESIDUAL', 'HAZARDOUS_SPECIAL_HANDLING', 'NEEDS_REVIEW'
);
CREATE TYPE "public"."waste_stage" AS ENUM (
  'IDENTIFIED', 'CLASSIFIED', 'PATHWAY_SELECTED', 'FACILITY_MATCHED',
  'COLLECTION_ASSIGNED', 'COLLECTED', 'TRANSPORTED', 'DELIVERY_SUBMITTED',
  'RECEIPT_CONFIRMED', 'RECOVERY_CONFIRMED'
);
CREATE TYPE "public"."verification_outcome" AS ENUM ('PENDING', 'APPROVED', 'MORE_EVIDENCE_REQUESTED', 'REJECTED');
CREATE TYPE "public"."ai_analysis_status" AS ENUM ('COMPLETED', 'UNCERTAIN', 'MODEL_NOT_AVAILABLE', 'FAILED');
CREATE TYPE "public"."ai_model_domain" AS ENUM ('CIVIC_ISSUE_DETECTION', 'WASTE_CLASSIFICATION', 'EVIDENCE_QUALITY');
CREATE TYPE "public"."facility_status" AS ENUM ('ACTIVE', 'LIMITED_CAPACITY', 'MAINTENANCE', 'OFFLINE');
CREATE TYPE "public"."karma_tx_type" AS ENUM ('EARNED', 'DEDUCTION', 'REVERSAL');

CREATE TABLE "departments" (
  "id" serial PRIMARY KEY NOT NULL,
  "code" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "description" text,
  "default_sla_hours" integer DEFAULT 24 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "departments_active_idx" ON "departments" ("is_active");

CREATE TABLE "users" (
  "id" serial PRIMARY KEY NOT NULL,
  "firebase_uid" text NOT NULL UNIQUE,
  "email" text NOT NULL UNIQUE,
  "full_name" text NOT NULL,
  "phone" text,
  "role" "user_role" DEFAULT 'CITIZEN' NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "email_verified" boolean DEFAULT false NOT NULL,
  "role_approved_by_user_id" integer,
  "last_login_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "users_role_idx" ON "users" ("role");
CREATE INDEX "users_active_idx" ON "users" ("is_active");

CREATE TABLE "citizen_profiles" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
  "ward_or_zone" text,
  "preferred_city" text,
  "karma_score" integer DEFAULT 0 NOT NULL,
  "verified_reports_count" integer DEFAULT 0 NOT NULL,
  "recovery_contributions_count" integer DEFAULT 0 NOT NULL,
  "achievements" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "citizen_profiles_karma_idx" ON "citizen_profiles" ("karma_score");

CREATE TABLE "worker_profiles" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
  "employee_id" text NOT NULL UNIQUE,
  "department_id" integer NOT NULL REFERENCES "departments"("id") ON DELETE RESTRICT,
  "assigned_area" text NOT NULL,
  "specialization" text,
  "is_available" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "worker_profiles_dept_idx" ON "worker_profiles" ("department_id");
CREATE INDEX "worker_profiles_available_idx" ON "worker_profiles" ("is_available");

CREATE TABLE "sla_policies" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "category" "complaint_category" NOT NULL,
  "priority" "priority_level" NOT NULL,
  "target_hours" integer DEFAULT 24 NOT NULL CHECK ("target_hours" > 0),
  "warning_threshold_percent" integer DEFAULT 75 NOT NULL,
  "auto_escalate_on_breach" boolean DEFAULT true NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "updated_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "sla_policies_cat_prio_uq" ON "sla_policies" ("category", "priority");

CREATE TABLE "complaints" (
  "id" serial PRIMARY KEY NOT NULL,
  "tracking_code" text NOT NULL UNIQUE,
  "idempotency_key" text UNIQUE,
  "reporter_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "parent_complaint_id" integer,
  "is_drainage_follow_up" boolean DEFAULT false NOT NULL,
  "requires_follow_up_transport" boolean DEFAULT false NOT NULL,
  "category" "complaint_category" NOT NULL,
  "custom_category_label" text,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "priority" "priority_level" DEFAULT 'MEDIUM' NOT NULL,
  "priority_factors" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" "complaint_status" DEFAULT 'SUBMITTED' NOT NULL,
  "assigned_department_id" integer REFERENCES "departments"("id") ON DELETE SET NULL,
  "latitude" double precision NOT NULL,
  "longitude" double precision NOT NULL,
  "address_text" text,
  "ward_or_zone" text,
  "location_source" text DEFAULT 'MANUAL_MAP' NOT NULL,
  "sla_deadline_at" timestamptz,
  "rejection_reason" text,
  "resolved_at" timestamptz,
  "reported_at" timestamptz DEFAULT now() NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "complaints_reporter_idx" ON "complaints" ("reporter_user_id");
CREATE INDEX "complaints_status_idx" ON "complaints" ("status");
CREATE INDEX "complaints_category_idx" ON "complaints" ("category");
CREATE INDEX "complaints_priority_idx" ON "complaints" ("priority");
CREATE INDEX "complaints_dept_idx" ON "complaints" ("assigned_department_id");
CREATE INDEX "complaints_sla_deadline_idx" ON "complaints" ("sla_deadline_at");
CREATE INDEX "complaints_parent_idx" ON "complaints" ("parent_complaint_id");
CREATE INDEX "complaints_geo_idx" ON "complaints" ("latitude", "longitude");

CREATE TABLE "complaint_images" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL REFERENCES "complaints"("id") ON DELETE CASCADE,
  "uploaded_by_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "image_role" text NOT NULL,
  "storage_key" text NOT NULL,
  "original_filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL CHECK ("size_bytes" > 0),
  "sha256_hash" text,
  "metadata_json" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "complaint_images_complaint_idx" ON "complaint_images" ("complaint_id");

CREATE TABLE "complaint_assignments" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL REFERENCES "complaints"("id") ON DELETE CASCADE,
  "worker_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "assigned_by_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "is_active" boolean DEFAULT true NOT NULL,
  "acknowledged_at" timestamptz,
  "notes" text,
  "assigned_at" timestamptz DEFAULT now() NOT NULL,
  "unassigned_at" timestamptz
);
CREATE INDEX "complaint_assignments_complaint_idx" ON "complaint_assignments" ("complaint_id");
CREATE INDEX "complaint_assignments_worker_active_idx" ON "complaint_assignments" ("worker_user_id", "is_active");

CREATE TABLE "complaint_status_history" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL REFERENCES "complaints"("id") ON DELETE CASCADE,
  "from_status" "complaint_status",
  "to_status" "complaint_status" NOT NULL,
  "changed_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "reason" text,
  "metadata_json" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "complaint_status_history_complaint_idx" ON "complaint_status_history" ("complaint_id");

CREATE TABLE "ai_analysis_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer REFERENCES "complaints"("id") ON DELETE CASCADE,
  "image_id" integer REFERENCES "complaint_images"("id") ON DELETE SET NULL,
  "model_domain" "ai_model_domain" NOT NULL,
  "model_name" text NOT NULL,
  "model_version" text,
  "status" "ai_analysis_status" NOT NULL,
  "predicted_label" text,
  "severity_estimate" text,
  "confidence_score" numeric(5,4),
  "uncertainty_flag" boolean DEFAULT false NOT NULL,
  "explanation_text" text,
  "raw_output_json" jsonb,
  "human_override_label" text,
  "reviewed_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "ai_analysis_complaint_idx" ON "ai_analysis_records" ("complaint_id");
CREATE INDEX "ai_analysis_domain_status_idx" ON "ai_analysis_records" ("model_domain", "status");

CREATE TABLE "verification_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL REFERENCES "complaints"("id") ON DELETE CASCADE,
  "before_image_id" integer REFERENCES "complaint_images"("id") ON DELETE SET NULL,
  "after_image_id" integer REFERENCES "complaint_images"("id") ON DELETE SET NULL,
  "worker_notes" text,
  "quality_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "blur_metric" numeric(8,3),
  "brightness_metric" numeric(8,3),
  "similarity_metric" numeric(5,4),
  "flagged_for_human_review" boolean DEFAULT false NOT NULL,
  "outcome" "verification_outcome" DEFAULT 'PENDING' NOT NULL,
  "reviewer_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "review_reason" text,
  "reviewed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "verification_records_complaint_idx" ON "verification_records" ("complaint_id");
CREATE INDEX "verification_records_outcome_idx" ON "verification_records" ("outcome");

CREATE TABLE "sla_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL UNIQUE REFERENCES "complaints"("id") ON DELETE CASCADE,
  "policy_id" integer REFERENCES "sla_policies"("id") ON DELETE SET NULL,
  "target_hours" integer NOT NULL,
  "started_at" timestamptz DEFAULT now() NOT NULL,
  "due_at" timestamptz NOT NULL,
  "breached_at" timestamptz,
  "is_breached" boolean DEFAULT false NOT NULL,
  "completed_at" timestamptz,
  "met_sla" boolean,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "sla_records_due_idx" ON "sla_records" ("due_at");
CREATE INDEX "sla_records_breached_idx" ON "sla_records" ("is_breached");

CREATE TABLE "escalation_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL REFERENCES "complaints"("id") ON DELETE CASCADE,
  "escalation_level" integer DEFAULT 1 NOT NULL,
  "reason" text NOT NULL,
  "escalated_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "escalated_to_department_id" integer REFERENCES "departments"("id") ON DELETE SET NULL,
  "resolved_note" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "escalation_records_complaint_idx" ON "escalation_records" ("complaint_id");

CREATE TABLE "recovery_facilities" (
  "id" serial PRIMARY KEY NOT NULL,
  "facility_code" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "facility_type" text NOT NULL,
  "address" text NOT NULL,
  "latitude" double precision NOT NULL,
  "longitude" double precision NOT NULL,
  "accepted_materials" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "accepted_pathways" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "capacity_tons_per_day" numeric(10,2) NOT NULL,
  "available_capacity_tons" numeric(10,2) NOT NULL,
  "processing_capability" text NOT NULL,
  "special_handling_authorized" boolean DEFAULT false NOT NULL,
  "e_waste_authorized" boolean DEFAULT false NOT NULL,
  "operating_status" "facility_status" DEFAULT 'ACTIVE' NOT NULL,
  "contact_name" text,
  "contact_phone" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "recovery_facilities_status_idx" ON "recovery_facilities" ("operating_status");
CREATE INDEX "recovery_facilities_geo_idx" ON "recovery_facilities" ("latitude", "longitude");

CREATE TABLE "waste_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_code" text NOT NULL UNIQUE,
  "source_complaint_id" integer REFERENCES "complaints"("id") ON DELETE SET NULL,
  "reported_by_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "material_class" "waste_material_class",
  "is_manual_other" boolean DEFAULT false NOT NULL,
  "manual_other_description" text,
  "recovery_pathway" "recovery_pathway" DEFAULT 'NEEDS_REVIEW' NOT NULL,
  "pathway_rationale" text,
  "contamination_warning" boolean DEFAULT false NOT NULL,
  "contamination_notes" text,
  "estimated_weight_kg" numeric(10,2),
  "collection_latitude" double precision NOT NULL,
  "collection_longitude" double precision NOT NULL,
  "current_stage" "waste_stage" DEFAULT 'IDENTIFIED' NOT NULL,
  "matched_facility_id" integer REFERENCES "recovery_facilities"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "waste_other_excludes_ai_class" CHECK (("is_manual_other" = false) OR ("material_class" IS NULL AND "manual_other_description" IS NOT NULL))
);
CREATE INDEX "waste_records_complaint_idx" ON "waste_records" ("source_complaint_id");
CREATE INDEX "waste_records_stage_idx" ON "waste_records" ("current_stage");
CREATE INDEX "waste_records_material_idx" ON "waste_records" ("material_class");

CREATE TABLE "waste_classification_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_record_id" integer NOT NULL REFERENCES "waste_records"("id") ON DELETE CASCADE,
  "model_name" text DEFAULT 'mobilenet_v3_small' NOT NULL,
  "model_version" text,
  "analysis_status" "ai_analysis_status" NOT NULL,
  "predicted_class" "waste_material_class",
  "confidence_score" numeric(5,4),
  "uncertainty_flag" boolean DEFAULT false NOT NULL,
  "class_probabilities" jsonb,
  "user_corrected_class" "waste_material_class",
  "user_marked_other" boolean DEFAULT false NOT NULL,
  "notes" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "waste_classification_waste_idx" ON "waste_classification_records" ("waste_record_id");

CREATE TABLE "facility_matches" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_record_id" integer NOT NULL REFERENCES "waste_records"("id") ON DELETE CASCADE,
  "facility_id" integer NOT NULL REFERENCES "recovery_facilities"("id") ON DELETE CASCADE,
  "rank" integer NOT NULL,
  "is_recommended" boolean DEFAULT false NOT NULL,
  "is_eligible" boolean NOT NULL,
  "distance_km" numeric(8,2),
  "suitability_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "rejection_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "selected_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "facility_matches_waste_idx" ON "facility_matches" ("waste_record_id");

CREATE TABLE "waste_collection_tasks" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_record_id" integer NOT NULL REFERENCES "waste_records"("id") ON DELETE CASCADE,
  "assigned_worker_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "assigned_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "status" text DEFAULT 'ASSIGNED' NOT NULL,
  "collected_weight_kg" numeric(10,2),
  "collection_notes" text,
  "collected_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "waste_collection_tasks_waste_idx" ON "waste_collection_tasks" ("waste_record_id");

CREATE TABLE "waste_transport_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_record_id" integer NOT NULL REFERENCES "waste_records"("id") ON DELETE CASCADE,
  "collection_task_id" integer REFERENCES "waste_collection_tasks"("id") ON DELETE SET NULL,
  "carrier_worker_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "vehicle_ref" text,
  "status" text DEFAULT 'IN_TRANSIT' NOT NULL,
  "departed_at" timestamptz,
  "arrived_at" timestamptz,
  "notes" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "waste_transport_waste_idx" ON "waste_transport_records" ("waste_record_id");

CREATE TABLE "waste_delivery_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_record_id" integer NOT NULL REFERENCES "waste_records"("id") ON DELETE CASCADE,
  "destination_facility_id" integer NOT NULL REFERENCES "recovery_facilities"("id") ON DELETE RESTRICT,
  "submitted_by_worker_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "proof_image_id" integer REFERENCES "complaint_images"("id") ON DELETE SET NULL,
  "delivered_weight_kg" numeric(10,2),
  "delivery_notes" text,
  "submitted_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "waste_delivery_waste_idx" ON "waste_delivery_records" ("waste_record_id");

CREATE TABLE "facility_receipts" (
  "id" serial PRIMARY KEY NOT NULL,
  "waste_record_id" integer NOT NULL REFERENCES "waste_records"("id") ON DELETE CASCADE,
  "delivery_record_id" integer REFERENCES "waste_delivery_records"("id") ON DELETE SET NULL,
  "facility_id" integer NOT NULL REFERENCES "recovery_facilities"("id") ON DELETE RESTRICT,
  "confirmed_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "receipt_number" text NOT NULL UNIQUE,
  "received_weight_kg" numeric(10,2),
  "processing_status" text DEFAULT 'RECEIPT_CONFIRMED' NOT NULL,
  "receipt_notes" text,
  "received_at" timestamptz DEFAULT now() NOT NULL,
  "recovery_confirmed_at" timestamptz
);
CREATE INDEX "facility_receipts_waste_idx" ON "facility_receipts" ("waste_record_id");

CREATE TABLE "karma_transactions" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "tx_type" "karma_tx_type" NOT NULL,
  "points_delta" integer NOT NULL,
  "rule_code" text NOT NULL,
  "reference_key" text NOT NULL UNIQUE,
  "complaint_id" integer REFERENCES "complaints"("id") ON DELETE SET NULL,
  "waste_record_id" integer REFERENCES "waste_records"("id") ON DELETE SET NULL,
  "reason" text NOT NULL,
  "approved_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "karma_transactions_user_idx" ON "karma_transactions" ("user_id");

CREATE TABLE "worker_performance_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "worker_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "period_start" timestamptz NOT NULL,
  "period_end" timestamptz NOT NULL,
  "tasks_completed" integer DEFAULT 0 NOT NULL,
  "tasks_overdue" integer DEFAULT 0 NOT NULL,
  "reopened_tasks" integer DEFAULT 0 NOT NULL,
  "avg_resolution_hours" numeric(8,2),
  "sla_compliance_percent" numeric(5,2),
  "verification_success_percent" numeric(5,2),
  "computed_score" numeric(5,2),
  "admin_review_notes" text,
  "reviewed_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "worker_performance_worker_idx" ON "worker_performance_records" ("worker_user_id");

CREATE TABLE "notifications" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "message" text NOT NULL,
  "category" text NOT NULL,
  "link_path" text,
  "is_read" boolean DEFAULT false NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "notifications_user_read_idx" ON "notifications" ("user_id", "is_read");

CREATE TABLE "audit_logs" (
  "id" serial PRIMARY KEY NOT NULL,
  "actor_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "actor_role" "user_role",
  "action" text NOT NULL,
  "entity_type" text NOT NULL,
  "entity_id" text,
  "details_json" jsonb,
  "ip_address" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" ("actor_user_id");
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" ("entity_type", "entity_id");
CREATE INDEX "audit_logs_created_idx" ON "audit_logs" ("created_at");
