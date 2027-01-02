CREATE TABLE "environment_build_packages" (
	"build_id" uuid NOT NULL,
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"early" text,
	CONSTRAINT "environment_build_packages_pk" PRIMARY KEY("build_id","registry","name","version")
);
--> statement-breakpoint
CREATE TABLE "environment_builds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"commit_sha" text NOT NULL,
	"plan" jsonb NOT NULL,
	"base_hash" text NOT NULL,
	"image" text NOT NULL,
	"operation_id" text NOT NULL,
	"nonce_hash" "bytea",
	"token_hash" "bytea",
	"trace_hash" "bytea",
	"client" text,
	"claimed_at" timestamp with time zone,
	"fetched_at" timestamp with time zone,
	"reported_at" timestamp with time zone,
	"witnesses" uuid[] DEFAULT '{}' NOT NULL,
	"stopped_at" integer,
	"exit_code" integer,
	"hosts" text[] DEFAULT '{}' NOT NULL,
	"refused" boolean DEFAULT false NOT NULL,
	"blocked" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"log" text DEFAULT '' NOT NULL,
	"stops" integer DEFAULT 0 NOT NULL,
	"arch" text,
	"sha256" text,
	"size" bigint,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	CONSTRAINT "environment_builds_state_check" CHECK ("environment_builds"."state" IN ('running','ready','failed','outside','stopped')),
	CONSTRAINT "environment_builds_finished_check" CHECK (("environment_builds"."state" = 'running') = ("environment_builds"."finished_at" IS NULL)),
	CONSTRAINT "environment_builds_ready_check" CHECK ("environment_builds"."state" <> 'ready' OR ("environment_builds"."arch" IS NOT NULL AND "environment_builds"."sha256" IS NOT NULL AND "environment_builds"."size" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "repository_environments" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"branch" text,
	"commit_sha" text,
	"plan" jsonb,
	"tried_at" timestamp with time zone NOT NULL,
	"wanted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"asked_at" timestamp with time zone,
	"image" text,
	"asked_session_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"ask_held_at" timestamp with time zone,
	CONSTRAINT "repository_environments_pk" PRIMARY KEY("workspace_id","repository_id"),
	CONSTRAINT "repository_environments_plan_check" CHECK (("repository_environments"."plan" IS NULL) = ("repository_environments"."commit_sha" IS NULL) AND ("repository_environments"."plan" IS NULL) = ("repository_environments"."branch" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "environment_build_packages" ADD CONSTRAINT "environment_build_packages_build_id_environment_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."environment_builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_builds" ADD CONSTRAINT "environment_builds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_builds" ADD CONSTRAINT "environment_builds_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_environments" ADD CONSTRAINT "repository_environments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_environments" ADD CONSTRAINT "repository_environments_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "environment_builds_one_at_a_time_idx" ON "environment_builds" USING btree (("released_at" IS NULL)) WHERE "environment_builds"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "environment_builds_repository_idx" ON "environment_builds" USING btree ("workspace_id","repository_id","started_at");--> statement-breakpoint
CREATE INDEX "environment_builds_token_idx" ON "environment_builds" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "environment_builds_trace_idx" ON "environment_builds" USING btree ("trace_hash");