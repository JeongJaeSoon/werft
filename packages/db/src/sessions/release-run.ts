import type { WorkerBinding } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { builtinToolsDenyOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { releaseLanguageOf } from "./response-language.ts";
import { threadAttachedOf } from "./thread-attachment.ts";

/** What a claim runs the session with beside its spec. */
export async function releaseRunOf(
  tx: Database,
  session: SessionRow,
): Promise<
  Pick<
    WorkerBinding,
    | "releaseLanguage"
    | "followsUserLanguage"
    | "callerToolsDeny"
    | "threadAttached"
  >
> {
  const callerToolsDeny = builtinToolsDenyOf(session.callerLimit);
  if (session.agentReleaseId === null) {
    return { callerToolsDeny, releaseLanguage: null };
  }
  const threadAttached = await threadAttachedOf(tx, session.id);
  const [release] = await tx
    .select({ snapshot: agentReleases.runtimeConfigSnapshot })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId))
    .limit(1);
  return {
    callerToolsDeny,
    ...(threadAttached ? { threadAttached } : {}),
    ...releaseLanguageOf(release?.snapshot),
  };
}
