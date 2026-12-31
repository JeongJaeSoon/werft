ALTER TABLE "person_routines" ADD COLUMN "name_hidden_from_writer" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "words_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "name_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "name_hidden_from_writer" boolean DEFAULT false NOT NULL;