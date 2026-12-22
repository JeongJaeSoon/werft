CREATE TABLE "session_repository_commands" (
	"session_id" uuid NOT NULL,
	"repository_id" text NOT NULL,
	"turn_id" bigint NOT NULL,
	"attempt_id" text NOT NULL,
	"moment" text NOT NULL,
	"config_commit" text NOT NULL,
	"config_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"can_report" boolean DEFAULT false NOT NULL,
	"outcome" text,
	"reported_at" timestamp with time zone,
	CONSTRAINT "session_repository_commands_pk" PRIMARY KEY("session_id","repository_id","turn_id"),
	CONSTRAINT "session_repository_commands_moment_check" CHECK ("session_repository_commands"."moment" IN ('session_start', 'resume')),
	CONSTRAINT "session_repository_commands_outcome_check" CHECK (("session_repository_commands"."outcome" IS NULL) = ("session_repository_commands"."reported_at" IS NULL) AND "session_repository_commands"."outcome" IN ('succeeded','refused','command_failed','no_result'))
);
--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "accepts_session_environment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "reports_repository_commands" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "session_repository_commands" ADD CONSTRAINT "session_repository_commands_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_repository_commands" ADD CONSTRAINT "session_repository_commands_turn_id_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."turns"("id") ON DELETE no action ON UPDATE no action;