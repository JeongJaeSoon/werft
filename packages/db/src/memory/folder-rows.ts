import {
  type HeldMemoryFolder,
  type MemoryFolderKey,
  memoryFolderKeyText,
} from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memoryFolders } from "../schema.ts";

const keyOf = (row: typeof memoryFolders.$inferSelect): MemoryFolderKey => {
  switch (row.kind) {
    case "everyone":
      return { kind: row.kind };
    case "team":
      return { kind: row.kind, teamId: row.teamId as string };
    case "person":
      return { kind: row.kind, userId: row.userId as string };
    case "channel":
    case "shared_channel":
      return {
        kind: row.kind,
        slackTeamId: row.slackTeamId as string,
        channelId: row.channelId as string,
      };
  }
};

/** The agent's folders of `keys`, in their order; one it has not is made. */
export async function memoryFoldersOf(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  keys: readonly MemoryFolderKey[],
): Promise<HeldMemoryFolder[]> {
  if (keys.length === 0) return [];
  const texts = keys.map(memoryFolderKeyText);
  const stored = () =>
    db
      .select()
      .from(memoryFolders)
      .where(
        and(
          eq(memoryFolders.agentId, agent.agentId),
          inArray(memoryFolders.key, texts),
        ),
      );
  let rows = await stored();
  if (rows.length < keys.length) {
    // In one order, so that two turns making the same ones cannot wait on
    // each other.
    const missing = keys
      .map((key, at) => ({ key, text: texts[at] as string }))
      .filter(({ text }) => !rows.some((row) => row.key === text))
      .sort((a, b) => (a.text < b.text ? -1 : 1));
    await db
      .insert(memoryFolders)
      .values(
        missing.map(({ key: { kind, ...of }, text }) => ({
          workspaceId: agent.workspaceId,
          agentId: agent.agentId,
          kind,
          key: text,
          ...of,
        })),
      )
      .onConflictDoNothing();
    rows = await stored();
  }
  return keys.map((key, at) => {
    const row = rows.find((one) => one.key === texts[at]);
    if (row === undefined) throw new Error(`No memory folder ${key.kind}`);
    return { id: row.id, key };
  });
}

/** Whose the folders of `ids` are; one that is not there is left out. */
export async function memoryFolderKeys(
  db: Database,
  ids: readonly string[],
): Promise<MemoryFolderKey[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(memoryFolders)
    .where(inArray(memoryFolders.id, [...ids]));
  return rows.map(keyOf);
}
