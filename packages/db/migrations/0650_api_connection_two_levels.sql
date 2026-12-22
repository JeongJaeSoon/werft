-- API connection keys at two levels: the workspace's and an agent's. The new
-- checks refuse a person's key. A person's key row is not deleted here: its
-- sealed value lives in secret_values, and dropping only the row would leave
-- that value without an owner. So the migration stops while one exists, and
-- the keys are removed through the product first. A wait on another session's
-- lock ends after 30 seconds, and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM "api_connection_keys" WHERE "subject" LIKE 'user:%') THEN
		RAISE EXCEPTION 'api_connection_keys still holds person keys (subject user:<id>); remove those keys and their sealed values first, this migration deletes nothing';
	END IF;
	IF EXISTS (SELECT 1 FROM "api_connections" WHERE 'user' = ANY("subject_kinds")) THEN
		RAISE EXCEPTION 'api_connections still lists the user level in subject_kinds; remove it from those connections first, this migration changes nothing';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "api_connection_keys" DROP CONSTRAINT "api_connection_keys_value_check";--> statement-breakpoint
ALTER TABLE "api_connections" DROP CONSTRAINT "api_connections_value_check";--> statement-breakpoint
ALTER TABLE "api_connection_keys" ADD CONSTRAINT "api_connection_keys_value_check" CHECK ("api_connection_keys"."version" > 0 AND ("api_connection_keys"."subject" = 'workspace' OR "api_connection_keys"."subject" ~ '^agent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));--> statement-breakpoint
ALTER TABLE "api_connections" ADD CONSTRAINT "api_connections_value_check" CHECK ("api_connections"."name" = btrim("api_connections"."name") AND char_length("api_connections"."name") BETWEEN 1 AND 64 AND "api_connections"."subject_kinds" <@ ARRAY['workspace', 'agent']::text[] AND ("api_connections"."methods" IS NULL OR (cardinality("api_connections"."methods") > 0 AND "api_connections"."methods" <@ ARRAY['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']::text[])) AND (cardinality("api_connections"."path_patterns") = 0 OR '' <> ALL("api_connections"."path_patterns")));--> statement-breakpoint
RESET lock_timeout;
