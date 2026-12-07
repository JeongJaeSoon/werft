import { eq } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { retiredCatalogMcp } from "../../schema.ts";

/** Whether `server` is a catalog row migration 0304 recorded. */
export async function isRetiredCatalogServer(
  executor: Database,
  server: string,
): Promise<boolean> {
  const [retired] = await executor
    .select({ name: retiredCatalogMcp.name })
    .from(retiredCatalogMcp)
    .where(eq(retiredCatalogMcp.name, server))
    .limit(1);
  return retired !== undefined;
}
