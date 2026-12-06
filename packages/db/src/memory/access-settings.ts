import type { MemoryAccess } from "@werft-ai/contracts";
import type { MemoryAccessStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { agentMemoryAccessIn, setAgentMemoryAccess } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { memoryCeilingOf, setMemoryCeiling } from "./ceiling.ts";

export function createPostgresMemoryAccessStore(
  db: Database,
): MemoryAccessStore {
  return {
    agentAccess: (workspaceId, agentId) =>
      agentMemoryAccessIn(db, workspaceId, agentId),
    async ceiling(workspaceId) {
      const [row] = rowsOf<{ ceiling: MemoryAccess }>(
        await db.execute(
          sql`SELECT ${memoryCeilingOf(workspaceId)} AS ceiling`,
        ),
      );
      return row?.ceiling ?? "read_write";
    },
    setAgentAccess: (input) => setAgentMemoryAccess(db, input),
    setCeiling: (input) => setMemoryCeiling(db, input),
  };
}
