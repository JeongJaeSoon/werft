CREATE TABLE "github_webhook_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"event" text,
	"repository" text,
	"failure" text,
	CONSTRAINT "github_webhook_deliveries_failure_check" CHECK ("github_webhook_deliveries"."failure" IN ('rate_limited', 'body_unreadable', 'processing_failed'))
);
--> statement-breakpoint
CREATE TABLE "github_webhook_mismatches" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"hours" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD CONSTRAINT "github_webhook_deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD CONSTRAINT "github_webhook_deliveries_connection_id_github_apps_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_webhook_mismatches" ADD CONSTRAINT "github_webhook_mismatches_connection_id_github_apps_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_webhook_deliveries_connection_idx" ON "github_webhook_deliveries" USING btree ("connection_id","received_at");--> statement-breakpoint
CREATE INDEX "github_webhook_deliveries_workspace_idx" ON "github_webhook_deliveries" USING btree ("workspace_id");