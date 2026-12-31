CREATE TABLE "masking_rule_sets" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"repository_id" bigint,
	"repository_owner_id" bigint,
	"repository_name" text,
	"branch" text,
	"state" text,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"file" text,
	"file_commit" text,
	"file_applied_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"claimed_until" timestamp with time zone,
	CONSTRAINT "masking_rule_sets_revision_check" CHECK ("masking_rule_sets"."revision" > 0),
	CONSTRAINT "masking_rule_sets_state_check" CHECK ("masking_rule_sets"."state" IN ('ok', 'invalid', 'absent', 'unreachable')),
	CONSTRAINT "masking_rule_sets_repository_check" CHECK (num_nonnulls("masking_rule_sets"."repository_id", "masking_rule_sets"."repository_owner_id", "masking_rule_sets"."repository_name", "masking_rule_sets"."branch", "masking_rule_sets"."state") IN (0, 5)),
	CONSTRAINT "masking_rule_sets_file_check" CHECK (num_nonnulls("masking_rule_sets"."file", "masking_rule_sets"."file_commit", "masking_rule_sets"."file_applied_at") IN (0, 3) AND ("masking_rule_sets"."file" IS NULL OR "masking_rule_sets"."state" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "masking_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"regex" text NOT NULL,
	"blocks_push" boolean NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "masking_rules_name_uniq" UNIQUE("workspace_id","name"),
	CONSTRAINT "masking_rules_revision_check" CHECK ("masking_rules"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "masking_rule_sets" ADD CONSTRAINT "masking_rule_sets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "masking_rules" ADD CONSTRAINT "masking_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;