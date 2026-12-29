CREATE TABLE "package_alerts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"advisory_id" text NOT NULL,
	"installed_at" timestamp with time zone NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by_user_id" uuid,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "package_alerts_version_key" UNIQUE("workspace_id","registry","name","version"),
	CONSTRAINT "package_alerts_resolved_check" CHECK (("package_alerts"."resolved_at" IS NULL) = ("package_alerts"."resolved_by_user_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "package_allowances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"reason" text NOT NULL,
	"allowed_by_user_id" uuid NOT NULL,
	"allowed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "package_allowances_reason_check" CHECK ("package_allowances"."reason" IN ('known_malware','release_too_new'))
);
--> statement-breakpoint
CREATE TABLE "package_update_sessions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checks" text,
	"checks_at" timestamp with time zone,
	CONSTRAINT "package_update_sessions_checks_check" CHECK ("package_update_sessions"."checks" IN ('failing','running','passing'))
);
--> statement-breakpoint
CREATE TABLE "repository_lockfiles" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"commit_sha" text,
	"versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"whole" boolean DEFAULT true NOT NULL,
	"read_at" timestamp with time zone,
	"tried_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_sha256" text,
	"update_claimed_at" timestamp with time zone,
	CONSTRAINT "repository_lockfiles_pk" PRIMARY KEY("workspace_id","repository_id")
);
--> statement-breakpoint
CREATE TABLE "repository_vulnerable_packages" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"severity" text NOT NULL,
	"fixed" text NOT NULL,
	"advisories" jsonb NOT NULL,
	CONSTRAINT "repository_vulnerable_packages_pk" PRIMARY KEY("workspace_id","repository_id","registry","name","version"),
	CONSTRAINT "repository_vulnerable_packages_severity_check" CHECK ("repository_vulnerable_packages"."severity" IN ('critical','high'))
);
--> statement-breakpoint
CREATE TABLE "session_package_notices" (
	"session_id" uuid NOT NULL,
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"severity" text NOT NULL,
	"advisory_id" text NOT NULL,
	"fixed" text NOT NULL,
	"told_attempt_id" text,
	"told_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_package_notices_pk" PRIMARY KEY("session_id","registry","name"),
	CONSTRAINT "session_package_notices_severity_check" CHECK ("session_package_notices"."severity" IN ('critical','high'))
);
--> statement-breakpoint
ALTER TABLE "package_advisory_list" ADD COLUMN "checked_sha256" text;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "updates_repository_id" text;--> statement-breakpoint
ALTER TABLE "package_alerts" ADD CONSTRAINT "package_alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_alerts" ADD CONSTRAINT "package_alerts_resolved_by_user_id_users_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_allowances" ADD CONSTRAINT "package_allowances_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_allowances" ADD CONSTRAINT "package_allowances_allowed_by_user_id_users_id_fk" FOREIGN KEY ("allowed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_update_sessions" ADD CONSTRAINT "package_update_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_update_sessions" ADD CONSTRAINT "package_update_sessions_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_lockfiles" ADD CONSTRAINT "repository_lockfiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_lockfiles" ADD CONSTRAINT "repository_lockfiles_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_vulnerable_packages" ADD CONSTRAINT "repository_vulnerable_packages_repository_fk" FOREIGN KEY ("workspace_id","repository_id") REFERENCES "public"."repository_lockfiles"("workspace_id","repository_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_package_notices" ADD CONSTRAINT "session_package_notices_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "package_allowances_package_idx" ON "package_allowances" USING btree ("workspace_id","registry","name");--> statement-breakpoint
CREATE INDEX "package_update_sessions_repository_idx" ON "package_update_sessions" USING btree ("repository_id","started_at");--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_updates_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("updates_repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routines_updates_repository_key" ON "routines" USING btree ("workspace_id","updates_repository_id") WHERE "routines"."updates_repository_id" IS NOT NULL AND "routines"."state" <> 'deleted';--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_updates_repository_check" CHECK ("routines"."updates_repository_id" IS NULL OR "routines"."kind" = 'task');