ALTER TYPE "public"."application_command" ADD VALUE 'UPLOAD_REREGISTRATION_PROOF';--> statement-breakpoint
ALTER TYPE "public"."application_command" ADD VALUE 'APPROVE_REREGISTRATION_PAYMENT';--> statement-breakpoint
ALTER TYPE "public"."application_command" ADD VALUE 'REJECT_REREGISTRATION_PAYMENT';--> statement-breakpoint
ALTER TYPE "public"."application_command" ADD VALUE 'VERIFY_REREGISTRATION_DOCUMENTS';--> statement-breakpoint
ALTER TYPE "public"."application_command" ADD VALUE 'ACCEPT_AGREEMENT';--> statement-breakpoint
CREATE TABLE "agreement_acceptances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"agreement_version_id" uuid NOT NULL,
	"typed_name" text NOT NULL,
	"user_id" text NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "reregistration_fee" integer;--> statement-breakpoint
ALTER TABLE "school_admission_settings" ADD COLUMN "enrolled_instructions" text;--> statement-breakpoint
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_agreement_version_id_school_agreement_versions_id_fk" FOREIGN KEY ("agreement_version_id") REFERENCES "public"."school_agreement_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agreement_acceptances_application" ON "agreement_acceptances" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE TRIGGER agreement_acceptances_forbid_change BEFORE UPDATE OR DELETE ON agreement_acceptances
  FOR EACH ROW EXECUTE FUNCTION forbid_history_change();
--> statement-breakpoint
CREATE TRIGGER agreement_acceptances_forbid_truncate BEFORE TRUNCATE ON agreement_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
--> statement-breakpoint
-- Registrasi ulang no longer has a review stage. Nothing but the simulator
-- could reach it, and nothing leads out of it now.
UPDATE applications SET stage = 'REREGISTRATION' WHERE stage = 'REREGISTRATION_REVIEW';
--> statement-breakpoint
-- Results published before registrasi ulang existed copied nothing. Copy what
-- the school asks for now, as publishing would have.
UPDATE applications AS a
SET reregistration_fee = s.reregistration_fee
FROM school_admission_settings AS s
WHERE a.stage = 'REREGISTRATION'
  AND a.reregistration_fee IS NULL
  AND s.admission_cycle_id = a.admission_cycle_id
  AND s.school_id = a.school_id;
--> statement-breakpoint
INSERT INTO application_document_requirements (application_id, stage, document_type, required)
SELECT a.id, 'REREGISTRATION', r.document_type, r.required
FROM applications AS a
JOIN document_requirements AS r
  ON r.admission_cycle_id = a.admission_cycle_id
  AND r.school_id = a.school_id
  AND r.stage = 'REREGISTRATION'
WHERE a.stage = 'REREGISTRATION'
ON CONFLICT DO NOTHING;
