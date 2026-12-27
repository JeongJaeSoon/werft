-- What an agent's admins are told of when it comes often in one session,
-- counted per window, and what the installation's own host names answered with.
-- An image before this one reads and writes neither table.
--
-- The foreign key would queue writers of sessions behind it while it waits on
-- another session's lock, so that wait ends. Every statement may run again
-- after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "installation_host_addresses" (
	"host" text NOT NULL,
	"address" text NOT NULL,
	"answered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installation_host_addresses_host_address_pk" PRIMARY KEY("host","address")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_signal_windows" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"egress" integer NOT NULL,
	"refused" integer NOT NULL,
	"masked" integer NOT NULL,
	CONSTRAINT "session_signal_windows_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action
);--> statement-breakpoint
RESET lock_timeout;
