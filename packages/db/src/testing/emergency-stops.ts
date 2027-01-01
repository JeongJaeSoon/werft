// Test fixture only: an agent with a session in a Slack thread, and the three
// emergency stops that reach it.
import { randomUUID } from "node:crypto";
import { slackOutboxChannelRefused } from "@werft-ai/contracts";
import {
  type Caller,
  SURFACE_OUTBOX_KIND_TABLE,
  type SurfaceOutboxKind,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import type { Database } from "../queries.ts";
import {
  sessionLinks,
  sessions,
  slackApps,
  slackOutbox,
  surfaceBindings,
} from "../schema.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { idOf, person } from "./people.ts";
import { fixtureSessionThread } from "./session-thread.ts";
import { newPartitionedSession } from "./sessions.ts";

export const STOP_REACHES = ["channel", "agent", "workspace"] as const;
export type StopReachName = (typeof STOP_REACHES)[number];

/** The stop of the agent, its one bound channel or its workspace, and its end. */
export async function emergencyStopOf(
  db: Database,
  {
    asker: principal,
    workspaceId,
    agentId,
  }: { asker: Caller; workspaceId: string; agentId: string },
  what: StopReachName,
) {
  const by = { principal, workspaceId, reason: "a leak suspected" };
  if (what === "agent") {
    const store = createPostgresAgentEmergencyStopStore(db);
    return {
      stop: () => store.stop({ ...by, agentId }),
      lift: () => store.reenable({ ...by, agentId }),
    };
  }
  if (what === "workspace") {
    const store = createPostgresWorkspaceEmergencyStopStore(db);
    const actorUserId = idOf(principal);
    return {
      stop: () => store.stop({ ...by, actorUserId }),
      lift: () => store.reenable({ ...by, actorUserId }),
    };
  }
  const store = createPostgresSurfaceBindingStore(db);
  const [binding] = await db
    .select({ id: surfaceBindings.id })
    .from(surfaceBindings)
    .where(eq(surfaceBindings.agentId, agentId));
  if (binding === undefined) throw new Error("no channel");
  const at = { ...by, agentId, bindingId: binding.id };
  return {
    stop: () => store.emergencyStop(at),
    lift: () => store.endEmergencyStop(at),
  };
}

const TO_PERSON = "U0PERSON";

/** Of the session given, which has no thread yet, or of a new one. */
export async function stoppableThread(db: Database, of?: string) {
  const sessionId =
    of ?? (await newPartitionedSession(db, "stop-posts")).sessionId;
  const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  const [at] = await db
    .select({
      workspaceId: sessionLinks.workspaceId,
      agentId: sessionLinks.agentId,
      installationId: sessionLinks.installationId,
      channelId: sessionLinks.channelId,
      slackAppId: slackApps.id,
      bindingId: sessionLinks.surfaceBindingId,
    })
    .from(sessionLinks)
    .innerJoin(slackApps, eq(slackApps.agentId, sessionLinks.agentId))
    .where(eq(sessionLinks.id, linkId));
  if (!at) throw new Error("no thread");
  const { bindingId, ...place } = at;
  const admin = await person(db, workspaceId, "owner");
  const by = { principal: admin, workspaceId, reason: "a drill" };
  const ofBinding = (id: string) => ({
    ...by,
    agentId: at.agentId,
    bindingId: id,
  });
  const ofAgent = { ...by, agentId: at.agentId };
  const ofWorkspace = { ...by, actorUserId: idOf(admin) };
  const channels = createPostgresSurfaceBindingStore(db);
  const agentStops = createPostgresAgentEmergencyStopStore(db);
  const workspaceStops = createPostgresWorkspaceEmergencyStopStore(db);
  const stops = {
    channel: (id = bindingId) => channels.emergencyStop(ofBinding(id)),
    agent: () => agentStops.stop(ofAgent),
    workspace: () => workspaceStops.stop(ofWorkspace),
  };
  const ends = {
    channel: (id = bindingId) => channels.endEmergencyStop(ofBinding(id)),
    agent: () => agentStops.reenable(ofAgent),
    workspace: () => workspaceStops.reenable(ofWorkspace),
  };
  return {
    ...place,
    bindingId,
    sessionId,
    linkId,
    /** `channel` names the binding of another channel than the thread's. */
    async stop(reach: StopReachName, channel?: string) {
      const { outcome } = await stops[reach](channel);
      if (outcome !== "stopped") throw new Error(outcome);
    },
    async turnOn(reach: StopReachName, channel?: string) {
      const { outcome } = await ends[reach](channel);
      if (outcome !== "ended" && outcome !== "reenabled") {
        throw new Error(outcome);
      }
    },
    /** A post of the agent there, `claimed` as one about to be sent. */
    async post(
      kind: SurfaceOutboxKind,
      {
        claimed,
        ...set
      }: Partial<typeof slackOutbox.$inferInsert> & { claimed?: true } = {},
    ): Promise<{ id: string; claimToken: string }> {
      const [id, claimToken] = [randomUUID(), randomUUID()];
      const { body, ...rest } = set;
      await db.insert(slackOutbox).values({
        id,
        ...place,
        kind,
        threadTs: `${800 + Math.random()}`,
        // A direct message to a person names them, not a channel.
        ...(slackOutboxChannelRefused({ kind, channelId: TO_PERSON })
          ? {}
          : { channelId: TO_PERSON, threadTs: "" }),
        ...(kind === "approval_dm" ? { sessionId } : {}),
        body: {
          text: kind,
          ...(kind === "finish_dm"
            ? { finished: { channel_id: place.channelId } }
            : {}),
          ...body,
        },
        slackUserId: kind === "notice" ? "U0ASKER" : null,
        dedupeKey: `test:${id}`,
        ...(SURFACE_OUTBOX_KIND_TABLE[kind].underStop === "edits"
          ? { progressKey: `test:${id}` }
          : {}),
        ...(claimed
          ? { claimToken, leaseExpiresAt: new Date(Date.now() + 60_000) }
          : {}),
        ...rest,
      });
      return { id, claimToken };
    },
  };
}

export type StoppableThread = Awaited<ReturnType<typeof stoppableThread>>;
