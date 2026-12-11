-- host is a host key: lower case ASCII, no trailing dot, IPv6 without
-- brackets. network is what the host resolved to when added; private only
-- once an owner or admin acknowledged it. created_by_user_id has no foreign
-- key, so the row outlives the account. The agent foreign key carries the
-- workspace, so a row cannot name another workspace's agent.
CREATE TABLE "workspace_egress_destinations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"network" text NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_egress_destinations_scope_host_key" UNIQUE NULLS NOT DISTINCT("workspace_id","agent_id","host","port"),
	CONSTRAINT "workspace_egress_destinations_value_check" CHECK ("workspace_egress_destinations"."port" BETWEEN 1 AND 65535 AND "workspace_egress_destinations"."network" IN ('public', 'private') AND "workspace_egress_destinations"."host" <> '' AND "workspace_egress_destinations"."host" = lower("workspace_egress_destinations"."host") AND "workspace_egress_destinations"."host" !~ '[*/ ]')
);
--> statement-breakpoint
ALTER TABLE "workspace_egress_destinations" ADD CONSTRAINT "workspace_egress_destinations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_egress_destinations" ADD CONSTRAINT "workspace_egress_destinations_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;