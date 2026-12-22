CREATE TABLE "repository_configs" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"branch" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"line" integer,
	"head_commit" text,
	"good_commit" text,
	"good_config" jsonb,
	"good_at" timestamp with time zone,
	CONSTRAINT "repository_configs_workspace_id_repository_id_branch_pk" PRIMARY KEY("workspace_id","repository_id","branch"),
	CONSTRAINT "repository_configs_outcome_check" CHECK ("repository_configs"."outcome" IN ('ok', 'absent', 'unreachable', 'invalid', 'unknown_version')),
	CONSTRAINT "repository_configs_good_check" CHECK (("repository_configs"."good_commit" IS NULL) = ("repository_configs"."good_config" IS NULL) AND ("repository_configs"."good_commit" IS NULL) = ("repository_configs"."good_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "repository_configs" ADD CONSTRAINT "repository_configs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_configs" ADD CONSTRAINT "repository_configs_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE cascade ON UPDATE no action;