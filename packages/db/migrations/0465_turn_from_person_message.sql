-- Whether the turn's input was handed on from a person's own message (a
-- mention or a DM), so its model calls are a person's to wait on. It does
-- not change where the turn waits in line. A constant default, so adding it
-- rewrites no row; older rows and a release that does not write it read
-- false.
ALTER TABLE "turns" ADD COLUMN "from_person_message" boolean DEFAULT false NOT NULL;