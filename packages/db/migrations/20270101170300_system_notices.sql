CREATE TABLE "system_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"kind" text NOT NULL,
	"facts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "system_notices_event_key" UNIQUE("workspace_id","source_key","kind","user_id")
);
--> statement-breakpoint
ALTER TABLE "system_notices" ADD CONSTRAINT "system_notices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_notices" ADD CONSTRAINT "system_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "system_notices_reader_idx" ON "system_notices" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "system_notices_created_at_idx" ON "system_notices" USING btree ("created_at");