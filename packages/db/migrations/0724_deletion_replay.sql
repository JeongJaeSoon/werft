CREATE TABLE "deletion_replay" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"served_by" text NOT NULL,
	"written_in" text NOT NULL,
	"replayed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deletion_replay_single_row_check" CHECK ("deletion_replay"."id")
);
