CREATE TYPE "public"."interview_outcome" AS ENUM('ATTENDED', 'NO_SHOW');--> statement-breakpoint
CREATE TABLE "interview_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interview_id" uuid NOT NULL,
	"outcome" "interview_outcome" NOT NULL,
	"recorded_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_outcomes_interview_id_unique" UNIQUE("interview_id")
);
--> statement-breakpoint
CREATE TABLE "interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"mode" "interview_mode" NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"interviewer_staff_id" uuid NOT NULL,
	"place" text,
	"link" text,
	"message" text,
	"created_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interviews_application_sequence_unique" UNIQUE("application_id","sequence"),
	CONSTRAINT "interviews_place_or_link" CHECK (case "interviews"."mode" when 'ONLINE' then "interviews"."link" is not null and "interviews"."place" is null else "interviews"."place" is not null and "interviews"."link" is null end)
);
--> statement-breakpoint
ALTER TABLE "interview_outcomes" ADD CONSTRAINT "interview_outcomes_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_outcomes" ADD CONSTRAINT "interview_outcomes_recorded_by_staff_id_staff_users_id_fk" FOREIGN KEY ("recorded_by_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_interviewer_staff_id_staff_users_id_fk" FOREIGN KEY ("interviewer_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_created_by_staff_id_staff_users_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interviews_interviewer_starts_at" ON "interviews" USING btree ("interviewer_staff_id","starts_at");--> statement-breakpoint
CREATE INDEX "interviews_starts_at" ON "interviews" USING btree ("starts_at");--> statement-breakpoint
CREATE TRIGGER interviews_forbid_change BEFORE UPDATE OR DELETE ON interviews
  FOR EACH ROW EXECUTE FUNCTION forbid_history_change();
--> statement-breakpoint
CREATE TRIGGER interviews_forbid_truncate BEFORE TRUNCATE ON interviews
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
--> statement-breakpoint
CREATE TRIGGER interview_outcomes_forbid_change BEFORE UPDATE OR DELETE ON interview_outcomes
  FOR EACH ROW EXECUTE FUNCTION forbid_history_change();
--> statement-breakpoint
CREATE TRIGGER interview_outcomes_forbid_truncate BEFORE TRUNCATE ON interview_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_history_change();
