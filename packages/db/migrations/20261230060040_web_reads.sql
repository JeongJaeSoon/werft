CREATE TABLE "web_addresses" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"session_id" uuid,
	"topic_id" uuid,
	"conversation_turn_id" uuid,
	"kind" text NOT NULL,
	"digest" "bytea" NOT NULL,
	"beginnings" bigint[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_addresses_kind_check" CHECK ("web_addresses"."kind" IN ('met','given','said','host','value')),
	CONSTRAINT "web_addresses_place_check" CHECK (num_nonnulls("web_addresses"."session_id", "web_addresses"."topic_id") = 1 AND num_nulls("web_addresses"."topic_id", "web_addresses"."conversation_turn_id") <> 1),
	CONSTRAINT "web_addresses_digest_check" CHECK (octet_length("web_addresses"."digest") = 32),
	CONSTRAINT "web_addresses_beginnings_check" CHECK (("web_addresses"."kind" IN ('given', 'said')) = ("web_addresses"."beginnings" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "web_read_grants" (
	"token_hash" "bytea" PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"attempt_id" text NOT NULL,
	"address" text NOT NULL,
	"network" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "web_read_grants_network_check" CHECK ("web_read_grants"."network" IN ('public', 'private'))
);
--> statement-breakpoint
CREATE TABLE "written_web_addresses" (
	"person_id" uuid NOT NULL,
	"digest" "bytea" NOT NULL,
	"beginnings" bigint[] NOT NULL,
	CONSTRAINT "written_web_addresses_person_id_digest_pk" PRIMARY KEY("person_id","digest"),
	CONSTRAINT "written_web_addresses_digest_check" CHECK (octet_length("written_web_addresses"."digest") = 32)
);
--> statement-breakpoint
ALTER TABLE "written_web_addresses" ADD CONSTRAINT "written_web_addresses_person_id_users_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_addresses" ADD CONSTRAINT "web_addresses_person_id_users_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_addresses" ADD CONSTRAINT "web_addresses_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_read_grants" ADD CONSTRAINT "web_read_grants_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "web_addresses_session_uniq" ON "web_addresses" USING btree ("session_id","kind","digest") WHERE "web_addresses"."session_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "web_addresses_topic_uniq" ON "web_addresses" USING btree ("topic_id","kind","digest","conversation_turn_id") WHERE "web_addresses"."topic_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "web_addresses_person_idx" ON "web_addresses" USING btree ("person_id","digest");--> statement-breakpoint
CREATE INDEX "web_addresses_beginnings_idx" ON "web_addresses" USING gin ("beginnings") WHERE "web_addresses"."beginnings" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "written_web_addresses_beginnings_idx" ON "written_web_addresses" USING gin ("beginnings");--> statement-breakpoint
CREATE INDEX "web_read_grants_session_idx" ON "web_read_grants" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "web_read_grants_expires_idx" ON "web_read_grants" USING btree ("expires_at");