-- The conversation runtimes' bearers, by hash. A new table with no foreign
-- key, so it locks no other table. The API fills it from its own launch
-- environment when it starts; an older image never reads it.
CREATE TABLE "conversation_runtime_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"origin" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"first_used_at" timestamp with time zone,
	"turns_at_once" integer,
	"reported_at" timestamp with time zone,
	"retiring_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "conversation_runtime_tokens_name_check" CHECK (char_length("conversation_runtime_tokens"."name") BETWEEN 1 AND 64),
	CONSTRAINT "conversation_runtime_tokens_origin_check" CHECK ("conversation_runtime_tokens"."origin" IN ('issued', 'env') AND ("conversation_runtime_tokens"."origin" = 'issued' OR "conversation_runtime_tokens"."created_by" IS NULL)),
	CONSTRAINT "conversation_runtime_tokens_turns_at_once_check" CHECK ("conversation_runtime_tokens"."turns_at_once" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_runtime_tokens_hash_uniq" ON "conversation_runtime_tokens" USING btree ("token_hash");