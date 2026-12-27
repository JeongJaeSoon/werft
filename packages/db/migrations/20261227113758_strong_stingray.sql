CREATE TABLE "package_advisory_list" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"content" "bytea",
	"sha256" text,
	"generated_at" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"failing" boolean DEFAULT false NOT NULL,
	CONSTRAINT "package_advisory_list_one_row_check" CHECK ("package_advisory_list"."id"),
	CONSTRAINT "package_advisory_list_content_check" CHECK (("package_advisory_list"."content" IS NULL) = ("package_advisory_list"."sha256" IS NULL) AND ("package_advisory_list"."content" IS NULL) = ("package_advisory_list"."generated_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "package_versions" (
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"first_installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "package_versions_pk" PRIMARY KEY("registry","name","version")
);
--> statement-breakpoint
CREATE TABLE "session_package_versions" (
	"session_id" uuid NOT NULL,
	"registry" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"early" text,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_package_versions_pk" PRIMARY KEY("session_id","registry","name","version"),
	CONSTRAINT "session_package_versions_early_check" CHECK ("session_package_versions"."early" IN ('fix','lockfile'))
);
--> statement-breakpoint
ALTER TABLE "session_package_versions" ADD CONSTRAINT "session_package_versions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_package_versions_version_idx" ON "session_package_versions" USING btree ("registry","name","version");