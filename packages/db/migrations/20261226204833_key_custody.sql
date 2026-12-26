CREATE TABLE "key_custody" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"key_ref" text,
	"work_key" text,
	"moving" boolean DEFAULT false NOT NULL,
	"next_key_ref" text,
	"next_work_key" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "key_custody_one_row_check" CHECK ("key_custody"."id" = 1),
	CONSTRAINT "key_custody_keys_check" CHECK (("key_custody"."key_ref" IS NULL) = ("key_custody"."work_key" IS NULL) AND ("key_custody"."next_key_ref" IS NULL) = ("key_custody"."next_work_key" IS NULL) AND ("key_custody"."moving" OR "key_custody"."next_key_ref" IS NULL) AND ("key_custody"."key_ref" IS NOT NULL OR "key_custody"."next_key_ref" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "egress_cas" ADD COLUMN "wrapped_key" text;--> statement-breakpoint
ALTER TABLE "egress_cas" ADD COLUMN "key_ref" text;--> statement-breakpoint
ALTER TABLE "secret_values" ADD COLUMN "wrapped_key" text;--> statement-breakpoint
ALTER TABLE "secret_values" ADD COLUMN "key_ref" text;--> statement-breakpoint
ALTER TABLE "egress_cas" ADD CONSTRAINT "egress_cas_wrapped_key_check" CHECK (("egress_cas"."wrapped_key" IS NULL) = ("egress_cas"."key_ref" IS NULL) AND ("egress_cas"."key_ciphertext" IS NOT NULL OR "egress_cas"."wrapped_key" IS NULL));--> statement-breakpoint
ALTER TABLE "secret_values" ADD CONSTRAINT "secret_values_wrapped_key_check" CHECK (("secret_values"."wrapped_key" IS NULL) = ("secret_values"."key_ref" IS NULL));