CREATE TABLE "held_address_notices" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"told_as" text NOT NULL,
	"told_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_directories" (
	"provider_id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"acts_since" timestamp with time zone,
	"connected_by" uuid NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"token_hash" "bytea",
	"account_email" text,
	"company_id" text,
	"heard_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"broken_at" timestamp with time zone,
	"broken_reason" text,
	CONSTRAINT "login_directories_kind_check" CHECK (CASE "login_directories"."kind" WHEN 'scim' THEN "login_directories"."token_hash" IS NOT NULL AND "login_directories"."next_check_at" IS NULL WHEN 'google' THEN "login_directories"."token_hash" IS NULL AND "login_directories"."next_check_at" IS NOT NULL ELSE false END),
	CONSTRAINT "login_directories_broken_check" CHECK (("login_directories"."broken_at" IS NULL) = ("login_directories"."broken_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "login_directory_people" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider_id" uuid NOT NULL,
	"external_id" text,
	"former_external_id" text,
	"company_id" text,
	"user_name" text NOT NULL,
	"profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"addresses" text[] DEFAULT '{}' NOT NULL,
	"user_id" uuid,
	"active" boolean,
	"acted" boolean,
	"off_as" text[],
	"linked_while_off" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "login_directory_people_deleted_check" CHECK ("login_directory_people"."deleted_at" IS NULL OR "login_directory_people"."active" IS NOT TRUE)
);
--> statement-breakpoint
CREATE TABLE "unlinked_members" (
	"provider_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"unlinked_at" timestamp with time zone,
	"address_held" boolean DEFAULT false NOT NULL,
	CONSTRAINT "unlinked_members_provider_id_user_id_pk" PRIMARY KEY("provider_id","user_id"),
	CONSTRAINT "unlinked_members_says_check" CHECK ("unlinked_members"."unlinked_at" IS NOT NULL OR "unlinked_members"."address_held")
);
--> statement-breakpoint
ALTER TABLE "login_methods" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "ended_by_provider_id" uuid;--> statement-breakpoint
ALTER TABLE "login_directories" ADD CONSTRAINT "login_directories_provider_id_login_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."login_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_directories" ADD CONSTRAINT "login_directories_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_directory_people" ADD CONSTRAINT "login_directory_people_provider_id_login_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."login_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_directory_people" ADD CONSTRAINT "login_directory_people_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unlinked_members" ADD CONSTRAINT "unlinked_members_provider_id_login_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."login_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "login_directory_people_name_uniq" ON "login_directory_people" USING btree ("provider_id",lower("user_name")) WHERE "login_directory_people"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "login_directory_people_user_uniq" ON "login_directory_people" USING btree ("provider_id","user_id") WHERE "login_directory_people"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "login_directory_people_user_idx" ON "login_directory_people" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "login_directory_people_news_idx" ON "login_directory_people" USING btree ("provider_id") WHERE "login_directory_people"."active" IS DISTINCT FROM "login_directory_people"."acted";--> statement-breakpoint
CREATE INDEX "unlinked_members_user_idx" ON "unlinked_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_ended_by_provider_id_login_providers_id_fk" FOREIGN KEY ("ended_by_provider_id") REFERENCES "public"."login_providers"("id") ON DELETE no action ON UPDATE no action;