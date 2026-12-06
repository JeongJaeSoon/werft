CREATE TABLE "provider_throttles" (
	"connection_id" text NOT NULL,
	"model" text NOT NULL,
	"throttled_until" timestamp with time zone NOT NULL,
	"last_throttled_at" timestamp with time zone NOT NULL,
	"throttled_count" bigint NOT NULL,
	"first_throttled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "provider_throttles_connection_id_model_pk" PRIMARY KEY("connection_id","model")
);
