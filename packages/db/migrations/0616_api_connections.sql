-- API connections and their keys at three levels. New tables. The foreign
-- keys lock agents and workspaces while added; writes to those would queue
-- behind a wait on another session's lock, so the wait ends, and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "agent_api_connections" (
	"agent_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"enabled_by_user_id" uuid,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_api_connections_agent_id_connection_id_pk" PRIMARY KEY("agent_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "api_connection_fields" (
	"connection_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"field_no" integer NOT NULL,
	"env_name" text NOT NULL,
	"placement" text NOT NULL,
	"param_name" text,
	"fake_prefix" text DEFAULT '' NOT NULL,
	"fake_length" integer,
	CONSTRAINT "api_connection_fields_pk" PRIMARY KEY("connection_id","field_no"),
	CONSTRAINT "api_connection_fields_env_name_key" UNIQUE("workspace_id","env_name"),
	CONSTRAINT "api_connection_fields_value_check" CHECK ("api_connection_fields"."field_no" >= 1 AND "api_connection_fields"."env_name" ~ '^[A-Z][A-Z0-9_]{0,63}$' AND "api_connection_fields"."placement" IN ('header', 'bearer', 'basic_password', 'query') AND CASE "api_connection_fields"."placement" WHEN 'header' THEN "api_connection_fields"."param_name" IS NOT NULL AND "api_connection_fields"."param_name" ~ '^[a-z0-9][a-z0-9_-]*$' WHEN 'query' THEN "api_connection_fields"."param_name" IS NOT NULL AND "api_connection_fields"."param_name" <> '' AND "api_connection_fields"."param_name" !~ '[&=# ]' ELSE "api_connection_fields"."param_name" IS NULL END AND "api_connection_fields"."fake_prefix" ~ '^[!-~]*$' AND ("api_connection_fields"."fake_length" IS NULL OR "api_connection_fields"."fake_length" BETWEEN char_length("api_connection_fields"."fake_prefix") + 1 AND 4096))
);
--> statement-breakpoint
CREATE TABLE "api_connection_hosts" (
	"connection_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	CONSTRAINT "api_connection_hosts_pk" PRIMARY KEY("connection_id","host","port"),
	CONSTRAINT "api_connection_hosts_value_check" CHECK ("api_connection_hosts"."port" BETWEEN 1 AND 65535 AND "api_connection_hosts"."host" <> '' AND "api_connection_hosts"."host" = lower("api_connection_hosts"."host") AND "api_connection_hosts"."host" !~ '[*/ ]')
);
--> statement-breakpoint
CREATE TABLE "api_connection_keys" (
	"connection_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"set_by_user_id" uuid,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_connection_keys_pk" PRIMARY KEY("connection_id","subject"),
	CONSTRAINT "api_connection_keys_value_check" CHECK ("api_connection_keys"."version" > 0 AND ("api_connection_keys"."subject" = 'workspace' OR "api_connection_keys"."subject" ~ '^(agent|user):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
);
--> statement-breakpoint
CREATE TABLE "api_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"subject_kinds" text[] DEFAULT '{}' NOT NULL,
	"methods" text[],
	"path_patterns" text[] DEFAULT '{}' NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_connections_workspace_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "api_connections_name_key" UNIQUE("workspace_id","name"),
	CONSTRAINT "api_connections_value_check" CHECK ("api_connections"."name" = btrim("api_connections"."name") AND char_length("api_connections"."name") BETWEEN 1 AND 64 AND "api_connections"."subject_kinds" <@ ARRAY['workspace', 'agent', 'user']::text[] AND ("api_connections"."methods" IS NULL OR (cardinality("api_connections"."methods") > 0 AND "api_connections"."methods" <@ ARRAY['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']::text[])) AND (cardinality("api_connections"."path_patterns") = 0 OR '' <> ALL("api_connections"."path_patterns")))
);
--> statement-breakpoint
ALTER TABLE "agent_api_connections" ADD CONSTRAINT "agent_api_connections_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_api_connections" ADD CONSTRAINT "agent_api_connections_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."api_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_connection_fields" ADD CONSTRAINT "api_connection_fields_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."api_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_connection_hosts" ADD CONSTRAINT "api_connection_hosts_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."api_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_connection_keys" ADD CONSTRAINT "api_connection_keys_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."api_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_connections" ADD CONSTRAINT "api_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_api_connections_connection_idx" ON "agent_api_connections" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "api_connection_hosts_address_idx" ON "api_connection_hosts" USING btree ("workspace_id","host","port");--> statement-breakpoint
CREATE INDEX "api_connection_keys_set_by_idx" ON "api_connection_keys" USING btree ("set_by_user_id");--> statement-breakpoint
RESET lock_timeout;