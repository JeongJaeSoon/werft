import { MEMORY_SETTINGS, type MemoryAccess } from "@werft-ai/contracts";
import { type SettingValueSection, settingsStale } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memoryWorkspaceSettings } from "../schema.ts";
import { setMemoryCeiling } from "./ceiling.ts";

const CEILING: string = MEMORY_SETTINGS.memory_ceiling.id;

/** The memory ceiling as a settings file moves it. */
export const memoryCeilingSection: SettingValueSection<Database> = {
  values: [CEILING],
  async read(tx, workspaceId) {
    const [row] = await tx
      .select({ ceiling: memoryWorkspaceSettings.accessCeiling })
      .from(memoryWorkspaceSettings)
      .where(eq(memoryWorkspaceSettings.workspaceId, workspaceId));
    return new Map(row === undefined ? [] : [[CEILING, row.ceiling]]);
  },
  async write(tx, { principal, workspaceId, userId }, values) {
    const saved = await setMemoryCeiling(tx, {
      workspaceId,
      actorUserId: userId,
      principal,
      ceiling: values.get(CEILING) as MemoryAccess,
    });
    if (saved.outcome !== "saved" || saved.receiptId === null) {
      throw settingsStale();
    }
    return [saved.receiptId];
  },
};
