-- Requests to allow a host:port the workspace's agents were refused. Two new
-- tables, so no lock waits on a busy one. One open request per address (the
-- partial unique index); an agent's ask copies its recorded refusals, which
-- audit retention later deletes. requested_by and decided_by have no foreign
-- key, so the record outlives the account. The agent foreign key carries the
-- workspace, so an ask cannot name another workspace's agent.
CREATE TABLE "egress_allow_request_agents" (
	"request_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"requested_by_user_id" uuid,
	"note" text,
	"first_denied_at" timestamp with time zone NOT NULL,
	"last_denied_at" timestamp with time zone NOT NULL,
	"recorded_denied_turns" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "egress_allow_request_agents_request_id_agent_id_pk" PRIMARY KEY("request_id","agent_id"),
	CONSTRAINT "egress_allow_request_agents_value_check" CHECK ("egress_allow_request_agents"."recorded_denied_turns" >= 1 AND "egress_allow_request_agents"."first_denied_at" <= "egress_allow_request_agents"."last_denied_at")
);
--> statement-breakpoint
CREATE TABLE "egress_allow_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"state" text NOT NULL,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"scope" text,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "egress_allow_requests_value_check" CHECK ("egress_allow_requests"."port" BETWEEN 1 AND 65535 AND "egress_allow_requests"."host" <> '' AND "egress_allow_requests"."state" IN ('open', 'allowed', 'returned') AND ("egress_allow_requests"."state" = 'open') = ("egress_allow_requests"."decided_at" IS NULL) AND ("egress_allow_requests"."state" = 'allowed') = ("egress_allow_requests"."scope" IS NOT NULL) AND ("egress_allow_requests"."scope" IS NULL OR "egress_allow_requests"."scope" IN ('workspace', 'agent')) AND ("egress_allow_requests"."reason" IS NULL OR "egress_allow_requests"."state" = 'returned'))
);
--> statement-breakpoint
ALTER TABLE "egress_allow_request_agents" ADD CONSTRAINT "egress_allow_request_agents_request_id_egress_allow_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."egress_allow_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_allow_request_agents" ADD CONSTRAINT "egress_allow_request_agents_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "egress_allow_requests" ADD CONSTRAINT "egress_allow_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "egress_allow_request_agents_agent_idx" ON "egress_allow_request_agents" USING btree ("workspace_id","agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "egress_allow_requests_open_key" ON "egress_allow_requests" USING btree ("workspace_id","host","port") WHERE "egress_allow_requests"."state" = 'open';--> statement-breakpoint
CREATE INDEX "egress_allow_requests_address_idx" ON "egress_allow_requests" USING btree ("workspace_id","host","port");--> statement-breakpoint
CREATE INDEX "egress_allow_requests_workspace_idx" ON "egress_allow_requests" USING btree ("workspace_id","created_at");