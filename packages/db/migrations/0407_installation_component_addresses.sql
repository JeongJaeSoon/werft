-- What each running component (the API, the egress proxy, the scheduler,
-- the reconciler, Slack) said its own interface addresses are, a row per
-- process. The API holds every one of them off an upstream registered as on
-- the internal network. A new table alone: an image from before neither
-- reads nor writes it.
CREATE TABLE "installation_component_addresses" (
	"instance_id" uuid PRIMARY KEY NOT NULL,
	"component" text NOT NULL,
	"addresses" text[] NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installation_component_addresses_component_check" CHECK ("installation_component_addresses"."component" IN ('api', 'egress-proxy', 'scheduler', 'reconciler', 'slack'))
);
