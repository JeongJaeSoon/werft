CREATE TABLE "egress_cas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"certificate" "bytea" NOT NULL,
	"fingerprint" text NOT NULL,
	"not_after" timestamp with time zone NOT NULL,
	"key_version" integer,
	"key_nonce" "bytea",
	"key_ciphertext" "bytea",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "egress_cas_value_check" CHECK ("egress_cas"."state" IN ('current', 'next', 'retired') AND ("egress_cas"."state" = 'retired') = ("egress_cas"."retired_at" IS NOT NULL) AND ("egress_cas"."state" = 'retired') = ("egress_cas"."key_ciphertext" IS NULL) AND ("egress_cas"."key_ciphertext" IS NULL) = ("egress_cas"."key_nonce" IS NULL) AND ("egress_cas"."key_ciphertext" IS NULL) = ("egress_cas"."key_version" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "egress_cas_state_key" ON "egress_cas" USING btree ("state") WHERE "egress_cas"."state" <> 'retired';