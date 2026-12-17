import { PGlite } from "@electric-sql/pglite";
import { DrizzleQueryError, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";

/** The error a query fails with, from a real driver: `planted` its one parameter. */
export async function failedQuery(planted: string): Promise<DrizzleQueryError> {
  const client = new PGlite();
  try {
    await drizzle(client).execute(sql`select ${planted}::int4`);
  } catch (error) {
    if (error instanceof DrizzleQueryError) return error;
    throw error;
  } finally {
    await client.close();
  }
  throw new Error("the query was meant to fail");
}
