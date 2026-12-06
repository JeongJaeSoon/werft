-- Whether a person sent the turn's input themselves, so it waits in line as
-- short work however long its session ran. A constant default, so adding
-- it rewrites no row; older rows and a release that does not write it read
-- false, the line's rule before this column.
ALTER TABLE "turns" ADD COLUMN "sent_by_person" boolean DEFAULT false NOT NULL;
