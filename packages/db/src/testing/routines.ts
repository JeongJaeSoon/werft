// Test fixtures only.
import { randomUUID } from "node:crypto";
import type { RoutineLocalTime, RoutineTimeZone } from "@werft-ai/contracts";
import type {
  ChannelRoutineCreateInput,
  ChannelRoutineRecord,
  RoutineRecord,
  SessionViewer,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionLinks } from "../schema.ts";
import { fixtureSessionThread } from "./session-thread.ts";
import { newPartitionedSession, partitionedSession } from "./sessions.ts";
import { fixtureRelease } from "./spec-pins.ts";

export type RoutineWorld = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  sessionId: string;
};

/**
 * An agent with a Slack install, and a session in one of its threads; of the
 * shared fixture workspace unless `workspaceId` names a new one.
 */
export async function routineWorld(
  db: Database,
  workspaceId?: string,
): Promise<RoutineWorld> {
  const { sessionId } =
    workspaceId === undefined
      ? await newPartitionedSession(db, "routines")
      : {
          sessionId: await partitionedSession(db, `routines-${workspaceId}`, {
            principal: { ownerId: workspaceId },
            agentReleaseId: await fixtureRelease(db, workspaceId),
          }),
        };
  const { linkId } = await fixtureSessionThread(db, sessionId);
  const [link] = await db
    .select({
      workspaceId: sessionLinks.workspaceId,
      agentId: sessionLinks.agentId,
      installationId: sessionLinks.installationId,
    })
    .from(sessionLinks)
    .where(eq(sessionLinks.id, linkId));
  if (!link) throw new Error("routine world: no link");
  return { ...link, sessionId };
}

/** A reader of a routine's runs when which sessions it may open is not asked. */
export const RUN_READER: SessionViewer = {
  userId: null,
  apiKeyId: null,
  agentIds: [],
};

/** The routine as one that posts in a Slack channel. */
export function inChannel(routine: RoutineRecord): ChannelRoutineRecord {
  if (routine.talk !== null) throw new Error("fixture: it runs in a talk");
  return routine;
}

/** A daily routine posting in channel C1, due a minute ago unless told. */
export const routineInput = (
  world: RoutineWorld,
  overrides: Partial<ChannelRoutineCreateInput> = {},
): ChannelRoutineCreateInput => ({
  id: randomUUID(),
  workspaceId: world.workspaceId,
  agentId: world.agentId,
  createdByUserId: null,
  name: "monday pull requests",
  instructions: "list last week's pull requests",
  schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
  timeZone: "Asia/Seoul" as RoutineTimeZone,
  installationId: world.installationId,
  channelId: "C1",
  threadTs: null,
  talk: null,
  runTokenMax: null,
  kind: "task",
  sources: null,
  nextRunAt: Date.now() - 60_000,
  ...overrides,
});
