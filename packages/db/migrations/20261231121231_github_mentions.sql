CREATE TABLE "github_mention_reads" (
	"workspace_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"items_since" timestamp with time zone DEFAULT now() NOT NULL,
	"comments_since" timestamp with time zone DEFAULT now() NOT NULL,
	"lines_since" timestamp with time zone DEFAULT now() NOT NULL,
	"next_read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signalled_at" timestamp with time zone,
	"reading_since" timestamp with time zone,
	"app_slug" text,
	CONSTRAINT "github_mention_reads_pkey" PRIMARY KEY("workspace_id","repository_id")
);
--> statement-breakpoint
CREATE TABLE "github_mentions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"github_repository_id" bigint NOT NULL,
	"repository_id" text NOT NULL,
	"number" integer NOT NULL,
	"source" text NOT NULL,
	"comment_id" bigint NOT NULL,
	"author_id" bigint NOT NULL,
	"author_login" text NOT NULL,
	"state" text DEFAULT 'received' NOT NULL,
	"outcome" text,
	"agent_id" uuid,
	"session_id" uuid,
	"turn_sequence" integer,
	"asks_change" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone DEFAULT now(),
	"answer_id" bigint,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"asks_stop" boolean,
	"meant_agent_id" uuid,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL,
	"head_sha" text,
	"late" boolean DEFAULT false NOT NULL,
	"writer_seen_at" timestamp with time zone,
	"told_attempt_id" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "github_mentions_source_check" CHECK ("github_mentions"."source" IN ('item', 'comment', 'line')
        AND ("github_mentions"."comment_id" = 0) = ("github_mentions"."source" = 'item')),
	CONSTRAINT "github_mentions_state_check" CHECK ("github_mentions"."state" IN ('received', 'waiting', 'working', 'settled')
        AND ("github_mentions"."state" NOT IN ('waiting', 'working') OR ("github_mentions"."session_id" IS NOT NULL AND "github_mentions"."agent_id" IS NOT NULL))
        AND ("github_mentions"."state" <> 'working' OR "github_mentions"."turn_sequence" IS NOT NULL)),
	CONSTRAINT "github_mentions_settled_check" CHECK (("github_mentions"."state" = 'settled') = ("github_mentions"."outcome" IS NOT NULL)
        AND ("github_mentions"."state" = 'settled') = ("github_mentions"."settled_at" IS NOT NULL)
        AND ("github_mentions"."state" = 'settled') = ("github_mentions"."next_try_at" IS NULL)
        AND ("github_mentions"."outcome" IS NULL OR "github_mentions"."outcome" IN ('not_writer', 'not_a_person', 'edited_by_other', 'gone', 'repository_off', 'session_hidden', 'not_linked', 'no_agent_use', 'unknown_agent', 'which_agent', 'session_stopped', 'late', 'told_before', 'answered', 'no_reply', 'stopped', 'failed')))
);
--> statement-breakpoint
ALTER TABLE "github_mention_reads" ADD CONSTRAINT "github_mention_reads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_mentions" ADD CONSTRAINT "github_mentions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_mention_reads_due_idx" ON "github_mention_reads" USING btree ("next_read_at");--> statement-breakpoint
CREATE UNIQUE INDEX "github_mentions_text_uniq" ON "github_mentions" USING btree ("github_repository_id","number","source","comment_id");--> statement-breakpoint
CREATE INDEX "github_mentions_due_idx" ON "github_mentions" USING btree ("next_try_at") WHERE "github_mentions"."next_try_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "github_mentions_session_idx" ON "github_mentions" USING btree ("session_id") WHERE "github_mentions"."session_id" IS NOT NULL;