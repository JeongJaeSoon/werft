CREATE TABLE "told_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"attempt_id" text NOT NULL,
	"digest" "bytea" NOT NULL,
	"error" jsonb NOT NULL,
	"names" text[] DEFAULT '{}' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "told_errors" ADD CONSTRAINT "told_errors_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "told_errors" ADD CONSTRAINT "told_errors_attempt_id_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "told_errors_session_idx" ON "told_errors" USING btree ("session_id","digest");--> statement-breakpoint
CREATE INDEX "told_errors_attempt_idx" ON "told_errors" USING btree ("attempt_id","at");