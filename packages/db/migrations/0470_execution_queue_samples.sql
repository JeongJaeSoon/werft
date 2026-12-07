CREATE TABLE "execution_queue_samples" (
	"minute" timestamp with time zone PRIMARY KEY NOT NULL,
	"sessions_in_line" integer NOT NULL,
	"execution_slots_used" integer NOT NULL,
	"execution_slot_limit" integer NOT NULL
);
