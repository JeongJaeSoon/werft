import { specSourceSchema } from "@werft-ai/contracts";
import {
  LEGACY_CONFIG_TOKEN,
  runtimeConfigOfSpec,
  withEarlierConfig,
  withoutDeniedTools,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { builtinToolsDenyOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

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
      specSource: sessions.specSource,
      platformPrompt: sessions.platformPrompt,
      repositoryMode: sessions.repositoryMode,
      legacy: sessions.legacyRuntimeConfigs,
      callerLimit: sessions.callerLimit,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (held === undefined) return null;
  const source = specSourceSchema.safeParse(held.specSource);
  if (!source.success) return held.legacy ?? null;
  const config = runtimeConfigOfSpec(
    source.data,
    LEGACY_CONFIG_TOKEN,
    held.repositoryMode !== "none",
  );
  // The limit is pinned when the session is made, so every checkpoint it
  // wrote was digested over the list the limit left.
  const limited = {
    ...config,
    tools: withoutDeniedTools(
      config.tools,
      builtinToolsDenyOf(held.callerLimit),
    ),
  };
  const ran = held.platformPrompt
    ? { ...limited, platform_prompt: held.platformPrompt }
    : limited;
  // A digest scheme 1 checkpoint hashed the mode the spec recorded, which a
  // claim no longer runs; it is kept next to the one the session runs.
  const recorded = source.data.permission_mode;
  const kept =
    recorded === ran.permission_mode
      ? held.legacy
      : withEarlierConfig(held.legacy, { ...ran, permission_mode: recorded });
  return withEarlierConfig(kept, ran);
}
