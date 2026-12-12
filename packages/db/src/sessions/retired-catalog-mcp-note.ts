import { catalogMcpSkippedEventDataSchema } from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import { retiredCatalogMcpNotices } from "../schema.ts";
import { recordEvent } from "./session-events.ts";

// The first claim that leaves a retired catalog server out says so in the
// session's events; the notice row keeps a claim again from saying it twice.
// The claim holds the session row, as every events writer must.
export async function noteRetiredCatalogMcp(
  tx: Database,
  input: {
    sessionId: string;
    attemptId: string;
    server: string | null;
    now: Date;
  },
): Promise<void> {
  if (input.server === null) return;
  const [noted] = await tx
    .insert(retiredCatalogMcpNotices)
    .values({ sessionId: input.sessionId, server: input.server })
    .onConflictDoNothing()
    .returning({ sessionId: retiredCatalogMcpNotices.sessionId });
  if (noted === undefined) return;
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: catalogMcpSkippedEventDataSchema.parse({
      type: "system",
      subtype: "catalog_mcp_skipped",
      server: input.server,
    }),
    turnRowId: null,
    attemptId: input.attemptId,
    now: input.now,
  });
}
