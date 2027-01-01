SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "memory_secret_scans" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"rules" text NOT NULL,
	"found" integer[] NOT NULL,
	"told" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"tell_after" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_secret_scans_arrays_check" CHECK (coalesce(array_ndims("memory_secret_scans"."found"), 1) = 1 AND coalesce(array_ndims("memory_secret_scans"."told"), 1) = 1)
);
--> statement-breakpoint
ALTER TABLE "memory_secret_scans" ADD CONSTRAINT "memory_secret_scans_document_id_memory_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."memory_documents"("id") ON DELETE cascade ON UPDATE no action;