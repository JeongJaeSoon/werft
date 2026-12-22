CREATE TABLE "approval_spends" (
	"request_id" text PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"spent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approval_spends" ADD CONSTRAINT "approval_spends_request_id_pending_requests_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."pending_requests"("request_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_spends" ADD CONSTRAINT "approval_spends_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;