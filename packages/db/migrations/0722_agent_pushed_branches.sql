CREATE TABLE "agent_pushed_branches" (
	"github_repository_id" bigint NOT NULL,
	"branch" text NOT NULL,
	"pushed_at" timestamp with time zone,
	"merges_open" integer DEFAULT 0 NOT NULL,
	"run_starts_before" timestamp with time zone,
	CONSTRAINT "agent_pushed_branches_pkey" PRIMARY KEY("github_repository_id","branch")
);
