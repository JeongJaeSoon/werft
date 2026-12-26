// Test fixtures only: everyone who may start a session of an agent.
import { randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type AcceptSessionInput,
  type Caller,
  callerFor,
  type RecordedActor,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import { agents, apiKeys } from "../schema.ts";
import { routineInput } from "./routines.ts";
import {
  SLACK_CHANNEL,
  type SlackAcceptanceStage,
} from "./slack-acceptance.ts";
import { TEST_MODEL } from "./spec-pins.ts";

/** A caller through the stage's install that acts as its agent. */
const asAgent = (
  s: SlackAcceptanceStage,
  actor: Partial<RecordedActor>,
): Caller => ({
  ownerId: s.workspaceId,
  actor: {
    principal: { kind: "installation", id: s.installationId },
    userId: null,
    workspaceId: s.workspaceId,
    apiKeyId: null,
    agentId: s.agentId,
    ...actor,
  },
  subject: {
    principal: {
      kind: "installation",
      id: s.installationId,
      owner_id: s.workspaceId,
      workspace_id: s.workspaceId,
      scopes: ["sessions:read", "sessions:write"],
    },
    surface: { kind: "slack", agent_id: s.agentId, channel_id: SLACK_CHANNEL },
  },
  requestId: randomUUID(),
});

/** Each asker by name; all but the first are no person. */
export const START_ASKERS = {
  "a person": async (_db, s) => s.caller,
  "an agent's key": async (db, s) => {
    const id = randomUUID();
    const scopes = [...scopesForRole("admin")];
    await db.insert(apiKeys).values({
      id,
      keyHash: Buffer.from(randomUUID()),
      ownerId: s.workspaceId,
      workspaceId: s.workspaceId,
      kind: "agent",
      scopes,
      agentId: s.agentId,
    });
    return callerFor(
      {
        kind: "api_key",
        id,
        owner_id: s.workspaceId,
        workspace_id: s.workspaceId,
        scopes,
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: null, kind: "agent", agentId: s.agentId },
    );
  },
  "a Slack bot": async (db, s) => {
    const slackBotUserId = "U0BOT";
    await db
      .update(agents)
      .set({ slackAllowedBotUserIds: [slackBotUserId] })
      .where(eq(agents.id, s.agentId));
    return asAgent(s, { slackBotUserId });
  },
  "a routine": async (db, s) => {
    const { id } = await createPostgresRoutineStore(db).create(
      routineInput({ ...s, sessionId: randomUUID() }),
    );
    return asAgent(s, { routineId: id });
  },
} satisfies Record<
  string,
  (db: Database, s: SlackAcceptanceStage) => Promise<Caller>
>;

export type StartAsker = keyof typeof START_ASKERS;

/** A new session of the stage's agent, asked for by `principal`. */
export const plainStart = (
  s: SlackAcceptanceStage,
  principal: Caller,
): AcceptSessionInput => ({
  principal,
  idempotencyKey: randomUUID(),
  payloadHash: "create",
  model: TEST_MODEL,
  repository: "none",
  agentReleaseId: s.releaseId,
  message: "start",
  limits: { storageLimitBytes: 1e15 },
});
