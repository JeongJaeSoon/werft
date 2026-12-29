-- A person's name is read by everyone they work with, their address only by an
-- owner. An address kept as a name, or in one, keeps what stands before its @,
-- as a name left blank is made. Here and not where names are written or read,
-- so no writer and no reader can leave it out.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE FUNCTION "users_name_without_email"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."display_name" := regexp_replace(
    NEW."display_name",
    '([^[:space:]@<>()",;:]+)@[^[:space:]@<>()",;:]+\.[^[:space:]<>()",;:]+',
    '\1', 'g');
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "users_name_without_email" BEFORE INSERT OR UPDATE OF "display_name" ON "users"
  FOR EACH ROW EXECUTE FUNCTION "users_name_without_email"();--> statement-breakpoint
UPDATE "users" SET "display_name" = "display_name" WHERE "display_name" LIKE '%@%';
