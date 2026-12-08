CREATE TABLE "execution_seats" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"seats" integer NOT NULL,
	"basis" text NOT NULL,
	"memory_bytes" bigint,
	"cpus" integer,
	"seat_memory_bytes" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "execution_seats_single_row_check" CHECK ("execution_seats"."id"),
	CONSTRAINT "execution_seats_seats_check" CHECK ("execution_seats"."seats" >= 0),
	CONSTRAINT "execution_seats_basis_check" CHECK ("execution_seats"."basis" IN ('configured', 'default', 'computed'))
);
