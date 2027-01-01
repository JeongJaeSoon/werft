import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";

/** A statement's SQL on one line, without its comments. */
function statementText(query: string): string {
  return query
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A database on `client` that writes down each statement it sends while a
 * `record` call runs. A path that throws ends its list with the error's name.
 */
export function recordingDatabase(client: PGlite) {
  const seen: string[] = [];
  let on = false;
  const db = drizzle(client, {
    schema,
    logger: {
      logQuery(query: string) {
        if (on) seen.push(statementText(query));
      },
    },
  }) as unknown as Database;
  return {
    db,
    async record(run: () => Promise<unknown>): Promise<string[]> {
      seen.length = 0;
      on = true;
      try {
        await run();
      } catch (error) {
        seen.push(
          `! ${error instanceof Error ? error.constructor.name : "thrown"}`,
        );
      } finally {
        on = false;
      }
      return [...seen];
    },
  };
}
