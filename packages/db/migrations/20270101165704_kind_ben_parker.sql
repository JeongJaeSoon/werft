CREATE TABLE "tool_version_list" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"content" "bytea",
	"sha256" text,
	"generated_at" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"failing" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tool_version_list_one_row_check" CHECK ("tool_version_list"."id"),
	CONSTRAINT "tool_version_list_content_check" CHECK (("tool_version_list"."content" IS NULL) = ("tool_version_list"."sha256" IS NULL) AND ("tool_version_list"."content" IS NULL) = ("tool_version_list"."generated_at" IS NULL))
);
