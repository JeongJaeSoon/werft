-- The conversation runtimes' bearers, by hash. A new table with no foreign
-- key, so it locks no other table. The API fills it from its own launch
-- environment when it starts; an older image never reads it.
CREATE TABLE "conversation_runtime_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"seat" text NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"origin" text NOT NULL,
	"enrolled_via" text,
	"pod_uid" uuid,
	"runtime_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_used_at" timestamp with time zone,
	"turns_at_once" integer,
	"reported_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	CONSTRAINT "conversation_runtime_tokens_seat_check" CHECK (char_length("conversation_runtime_tokens"."seat") BETWEEN 1 AND 253),
	CONSTRAINT "conversation_runtime_tokens_origin_check" CHECK ("conversation_runtime_tokens"."origin" IN ('enrolled', 'env') AND ("conversation_runtime_tokens"."origin" = 'enrolled') = ("conversation_runtime_tokens"."enrolled_via" IS NOT NULL) AND ("conversation_runtime_tokens"."origin" = 'enrolled') = ("conversation_runtime_tokens"."runtime_id" IS NOT NULL)),
	CONSTRAINT "conversation_runtime_tokens_enrolled_via_check" CHECK ("conversation_runtime_tokens"."enrolled_via" IS NULL AND "conversation_runtime_tokens"."pod_uid" IS NULL OR "conversation_runtime_tokens"."enrolled_via" IS NOT NULL AND "conversation_runtime_tokens"."enrolled_via" IN ('kubernetes', 'socket') AND ("conversation_runtime_tokens"."enrolled_via" = 'kubernetes') = ("conversation_runtime_tokens"."pod_uid" IS NOT NULL)),
	CONSTRAINT "conversation_runtime_tokens_revoke_reason_check" CHECK ("conversation_runtime_tokens"."revoke_reason" IS NULL OR "conversation_runtime_tokens"."revoke_reason" IN ('reenrolled', 'left', 'operator', 'misuse') AND "conversation_runtime_tokens"."revoked_at" IS NOT NULL),
	CONSTRAINT "conversation_runtime_tokens_turns_at_once_check" CHECK ("conversation_runtime_tokens"."turns_at_once" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_runtime_tokens_hash_uniq" ON "conversation_runtime_tokens" USING btree ("token_hash");