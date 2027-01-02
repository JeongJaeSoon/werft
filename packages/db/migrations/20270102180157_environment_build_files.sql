CREATE TABLE "environment_build_files" (
	"build_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text,
	"method" text NOT NULL,
	"url" text NOT NULL,
	"user_agent" text,
	"accept" text,
	"status" integer,
	"location" text,
	"told" text,
	"sha256" text,
	CONSTRAINT "environment_build_files_pk" PRIMARY KEY("build_id","digest"),
	CONSTRAINT "environment_build_files_verdict_check" CHECK ("environment_build_files"."verdict" IN ('listed','compared','unverified','blocked'))
);
--> statement-breakpoint
CREATE TABLE "fetched_file_list" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"content" "bytea",
	"sha256" text,
	"generated_at" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"failing" boolean DEFAULT false NOT NULL,
	CONSTRAINT "fetched_file_list_one_row_check" CHECK ("fetched_file_list"."id"),
	CONSTRAINT "fetched_file_list_content_check" CHECK (("fetched_file_list"."content" IS NULL) = ("fetched_file_list"."sha256" IS NULL) AND ("fetched_file_list"."content" IS NULL) = ("fetched_file_list"."generated_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "environment_builds" ADD COLUMN "discarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "environment_build_files" ADD CONSTRAINT "environment_build_files_build_id_environment_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."environment_builds"("id") ON DELETE cascade ON UPDATE no action;