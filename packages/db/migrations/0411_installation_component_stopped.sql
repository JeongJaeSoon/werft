-- Set by a component's process on its way out. Its addresses stay held off
-- for the five minutes its row is read; the row stops counting as a running
-- process at once, so it no longer stands for whatever answers at one of
-- its addresses next. One nullable column: an image from before neither
-- reads nor writes it, and a row it writes has it null.
ALTER TABLE "installation_component_addresses" ADD COLUMN "stopped_at" timestamp with time zone;
