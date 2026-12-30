CREATE TABLE "mcp_token_revocations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"server_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"member_user_id" uuid,
	"connected_by_user_id" uuid,
	"account_email" text,
	"oauth" jsonb,
	"token" jsonb,
	"nonce" "bytea",
	"ciphertext" "bytea",
	"wrapped_key" text,
	"key_ref" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_token_revocations_token_check" CHECK (num_nonnulls("mcp_token_revocations"."token", "mcp_token_revocations"."nonce", "mcp_token_revocations"."ciphertext", "mcp_token_revocations"."next_at") IN (0, 4)
        AND ("mcp_token_revocations"."next_at" IS NOT NULL OR "mcp_token_revocations"."member_user_id" IS NOT NULL)
        AND ("mcp_token_revocations"."wrapped_key" IS NULL) = ("mcp_token_revocations"."key_ref" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "slack_account_states" (
	"workspace_id" uuid NOT NULL,
	"team_id" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"deactivated" boolean NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "slack_account_states_pk" PRIMARY KEY("workspace_id","team_id","slack_user_id")
);
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "disabled_via" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "cut_off_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "blocked_via" text;--> statement-breakpoint
ALTER TABLE "mcp_token_revocations" ADD CONSTRAINT "mcp_token_revocations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_token_revocations" ADD CONSTRAINT "mcp_token_revocations_server_id_workspace_mcp_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."workspace_mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_token_revocations" ADD CONSTRAINT "mcp_token_revocations_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_account_states" ADD CONSTRAINT "slack_account_states_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_token_revocations_due_idx" ON "mcp_token_revocations" USING btree ("next_at") WHERE "mcp_token_revocations"."next_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mcp_token_revocations_member_idx" ON "mcp_token_revocations" USING btree ("workspace_id","member_user_id") WHERE "mcp_token_revocations"."member_user_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_blocked_check" CHECK (("memberships"."blocked_at" IS NULL) = ("memberships"."blocked_via" IS NULL));