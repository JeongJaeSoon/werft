CREATE TABLE "repository_docker_notices" (
	"agent_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"config_commit" text NOT NULL,
	"notified_at" timestamp with time zone NOT NULL,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "repository_docker_notices_agent_id_repository_id_pk" PRIMARY KEY("agent_id","repository_id")
);
--> statement-breakpoint
ALTER TABLE "repository_docker_notices" ADD CONSTRAINT "repository_docker_notices_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_docker_notices" ADD CONSTRAINT "repository_docker_notices_repository_id_catalog_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."catalog_repositories"("id") ON DELETE cascade ON UPDATE no action;