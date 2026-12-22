import { createPostgresLookAroundProposals, type Database } from "@werft-ai/db";
import type { WerftMcpPartDeps } from "../api/routes/extensions/builtin/werft-mcp.ts";
import type { createInstallationConfigSource } from "./installation-config.ts";
import { wireWerftMcpStores } from "./werft-mcp.ts";

/** What the built-in `werft` server's parts read from the database. */
export function werftMcpStores(
  db: Database,
  config: Pick<ReturnType<typeof createInstallationConfigSource>, "get">,
): Omit<WerftMcpPartDeps, "authorization"> {
  return {
    ...wireWerftMcpStores(db),
    // How long a proposal opened now stays open, read as each one opens.
    lookAroundProposals: createPostgresLookAroundProposals(db, {
      openForMs: async () =>
        (await config.get("task_proposal_open_sec")) * 1000,
    }),
  };
}
