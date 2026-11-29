-- What the database server's own kernel says its addresses are: the two
-- procfs files that list them, returned as text for the API to parse. The
-- API holds every address of its own installation off an upstream
-- registered as on the internal network, and a server's name answers with
-- one address of it alone; where the database is one of the installation's
-- own services (compose), nothing else can tell the others.
--
-- SECURITY DEFINER: a server file is read by the owner's right, not the
-- caller's, so the role the apps connect as needs no such right of its own.
-- The function takes no argument and names its two paths itself: nothing a
-- caller gives reaches a path. search_path is pinned and the reader is named
-- in pg_catalog, so nothing in a caller's schema is called in its place.
-- PUBLIC may not run it: only its owner, the role migrations run as, and
-- whoever that role grants it to. 1 MiB of each file is read; the caller
-- takes a file that long for cut. The second file is absent on a kernel
-- built without IPv6, which is no address, not a failure.
--
-- An image from before never calls it. Each statement may run again.
CREATE OR REPLACE FUNCTION "installation_database_network_files"() RETURNS TABLE ("fib_trie" text, "if_inet6" text) LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.pg_read_file('/proc/net/fib_trie', 0, 1048576),
         pg_catalog.pg_read_file('/proc/net/if_inet6', 0, 1048576, true)
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "installation_database_network_files"() FROM PUBLIC;
