import type { PackedAdvisoryList } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  fetchedFileList,
  packageAdvisoryList,
  toolVersionList,
} from "./schema.ts";

/** A published list kept in one row: the one in use, and how the last try at a newer one went. */
function publishedList(list: typeof packageAdvisoryList) {
  return {
    async readAt(db: Database): Promise<Date | null> {
      const [row] = await db
        .select({ at: list.generatedAt })
        .from(list)
        .limit(1);
      return row?.at ?? null;
    },

    /**
     * The list in use; `unchanged` when the caller already holds it, by its
     * sha256, and null while there is none.
     */
    async read(
      db: Database,
      held: string | null = null,
    ): Promise<PackedAdvisoryList | "unchanged" | null> {
      const [row] = await db
        .select({
          sha256: list.sha256,
          content: sql<Uint8Array | null>`CASE WHEN ${list.sha256} IS DISTINCT FROM ${held}::text THEN ${list.content} END`,
        })
        .from(list)
        .limit(1);
      if (!row?.sha256) return null;
      if (row.sha256 === held) return "unchanged";
      if (row.content === null) {
        throw new Error("a published list with no content");
      }
      return { sha256: row.sha256, content: row.content };
    },

    /** Takes the list unless the one in use is as new; says whether it did. */
    async store(
      db: Database,
      next: { content: Uint8Array; sha256: string; generatedAt: Date },
    ): Promise<boolean> {
      const stored = await db
        .insert(list)
        .values(next)
        .onConflictDoUpdate({
          target: list.id,
          set: next,
          setWhere: sql`${list.generatedAt} IS NULL
        OR ${list.generatedAt} < excluded.generated_at`,
        })
        .returning({ id: list.id });
      return stored.length > 0;
    },

    /**
     * Whether it is time for another try at a newer list, which is then taken
     * to be made: one replica of many tries.
     */
    async claimFetch(
      db: Database,
      every: { ms: number; afterFailureMs: number },
    ): Promise<boolean> {
      const claimed = await db
        .insert(list)
        .values({ triedAt: sql`now()` })
        .onConflictDoUpdate({
          target: list.id,
          set: { triedAt: sql`now()` },
          setWhere: sql`${list.triedAt} IS NULL OR ${list.triedAt} <= now()
        - (CASE WHEN ${list.failing} THEN ${every.afterFailureMs}::double precision
          ELSE ${every.ms}::double precision END) * interval '1 millisecond'`,
        })
        .returning({ id: list.id });
      return claimed.length > 0;
    },

    /** Leaves a try that was cut short to be made again at the next look. */
    async releaseFetch(db: Database): Promise<void> {
      await db.update(list).set({ triedAt: null });
    },

    /** How the try went; true when that is not how the one before went. */
    async settleFetch(db: Database, failing: boolean): Promise<boolean> {
      const turned = await db
        .update(list)
        .set({ failing })
        .where(and(eq(list.id, true), eq(list.failing, !failing)))
        .returning({ id: list.id });
      return turned.length > 0;
    },
  };
}

export type PublishedList = ReturnType<typeof publishedList>;

export const packageAdvisories = publishedList(packageAdvisoryList);
export const {
  readAt: readPackageAdvisoryListAt,
  read: readPackageAdvisoryList,
  store: storePackageAdvisoryList,
  claimFetch: claimPackageAdvisoryFetch,
  settleFetch: settlePackageAdvisoryFetch,
} = packageAdvisories;
// Of the same columns but one, which nothing above names.
export const toolVersions = publishedList(
  toolVersionList as unknown as typeof packageAdvisoryList,
);
export const fetchedFiles = publishedList(
  fetchedFileList as unknown as typeof packageAdvisoryList,
);
