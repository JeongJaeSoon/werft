CREATE TABLE "agent_pushed_branches" (
	"github_repository_id" bigint NOT NULL,
	"branch" text NOT NULL,
	"pushed_at" timestamp with time zone,
	"run_starts_before" timestamp with time zone,
	CONSTRAINT "agent_pushed_branches_pkey" PRIMARY KEY("github_repository_id","branch")
);
