-- What a provider refuses now: a connection's key (401, model ''), or one
-- model to it (403). A new table, empty until a provider refuses, and the
-- connection a judgment's open call goes on, null on the rows already there.
-- An image before this one never reads or writes either.
ALTER TABLE "achievement_judgment_exchanges" ADD COLUMN "connection_id" text;--> statement-breakpoint
CREATE TABLE "provider_refusals" (
	"connection_id" text NOT NULL,
	"model" text NOT NULL,
	"status" integer NOT NULL,
	"first_refused_at" timestamp with time zone NOT NULL,
	"last_refused_at" timestamp with time zone NOT NULL,
	CONSTRAINT "provider_refusals_connection_id_model_pk" PRIMARY KEY("connection_id","model"),
	CONSTRAINT "provider_refusals_status_check" CHECK (("provider_refusals"."status" = 401 AND "provider_refusals"."model" = '') OR ("provider_refusals"."status" = 403 AND "provider_refusals"."model" <> ''))
);
