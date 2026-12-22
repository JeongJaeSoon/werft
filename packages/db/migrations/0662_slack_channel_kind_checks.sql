CREATE TABLE "slack_channel_kind_checks" (
	"installation_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "slack_channel_kind_checks_pk" PRIMARY KEY("installation_id","agent_id","channel_id")
);
