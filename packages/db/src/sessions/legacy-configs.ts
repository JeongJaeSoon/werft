import { specSourceSchema } from "@werft-ai/contracts";
import {
  LEGACY_CONFIG_TOKEN,
  sessionRuntimeConfig,
  withEarlierConfig,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { builtinToolsDenyOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { sessionRepositoryOf } from "./session-repository.ts";

/**
 * What `sessions.legacy_runtime_configs` holds once the session is pinned to
 * another release: the config it runs now, as a claim builds it, ahead of the
 * ones kept before. Read before the pin is written over, in the same
 * transaction. A spec that no longer parses keeps what the row held.
 */
export async function earlierConfigs(
  tx: Database,
  sessionId: string,
): Promise<unknown> {
  const [held] = await tx
    .select({
      id: sessions.id,
      specSource: sessions.specSource,
      platformPrompt: sessions.platformPrompt,
      repositoryMode: sessions.repositoryMode,
      repositoryId: sessions.repositoryId,
      repoUrl: sessions.repoUrl,
      branch: sessions.branch,
      legacy: sessions.legacyRuntimeConfigs,
      callerLimit: sessions.callerLimit,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (held === undefined) return null;
  const source = specSourceSchema.safeParse(held.specSource);
  if (!source.success) return held.legacy ?? null;
  // What a claim's binding holds of the row, read the way the claim reads
  // it. The limit is pinned when the session is made, so every checkpoint it
  // wrote was digested over the list the limit left.
  const ran = sessionRuntimeConfig(
    {
      spec: source.data,
      platformPrompt: held.platformPrompt,
      repository: sessionRepositoryOf(held),
      callerToolsDeny: builtinToolsDenyOf(held.callerLimit),
    },
    LEGACY_CONFIG_TOKEN,
  );
  // A digest scheme 1 checkpoint hashed the mode the spec recorded, which a
  // claim no longer runs; it is kept next to the one the session runs.
  const recorded = source.data.permission_mode;
  const kept =
    recorded === ran.permission_mode
      ? held.legacy
      : withEarlierConfig(held.legacy, { ...ran, permission_mode: recorded });
  return withEarlierConfig(kept, ran);
}
