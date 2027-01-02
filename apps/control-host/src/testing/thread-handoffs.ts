// Test fixtures only: an agent in a Slack channel that hands work to another
// from a thread. The tools, the api's pass and the Slack role's pass are the
// real ones; Slack's answers are stand-ins.
import { randomUUID } from "node:crypto";
import type {
  ConversationRuntimeId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  HandoffId,
  SessionId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { followUpHeld } from "@werft-ai/db/testing/follow-ups";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  type ChannelReadStanding,
  conversationWorkTool,
  createAgentService,
  createConversationHandoffTools,
  createTurnPeople,
  HAND_OFF_TOOL,
} from "@werft-ai/platform";
import { asc, eq } from "drizzle-orm";
import { slackHandoffWakes } from "../slack/handoff-wakes.ts";
import { wireWorkFinding } from "../wiring/agent-status.ts";
import { TEST_RUNTIMES, testCatalog } from "./catalog.ts";
import {
  callTool as callSessionTool,
  endLastTurn,
  handoffSessions,
  passOf,
  receiverSessionOf,
  storeOf,
} from "./handoffs.ts";
import { workspaceRelease } from "./releases.ts";
import { type HeldTurn, MINUTE, type WokenTurnWorld } from "./woken-turns.ts";

export type ToolAnswer = { text: string; isError: boolean };
export type ThreadHandoffs = Awaited<ReturnType<typeof threadHandoffs>>;

export async function threadHandoffs(w: WokenTurnWorld) {
  const { db } = w;
  const { workspaceId } = w.world;
  await joinFixtureTeam(db, workspaceId, w.person.userId);
  const receiver = async (): Promise<string> => {
    const { releaseId } = await workspaceRelease(db, { workspaceId });
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, releaseId));
    if (release === undefined) throw new Error("the release is not there");
    return release.agentId;
  };
  const sessions = handoffSessions(db);

  /** What Slack, or the channel reads, say now. */
  const now = {
    sharing: "internal" as "internal" | "external" | null,
    membership: "member" as "member" | "not_member" | "unconfirmed",
    reads: {
      open: true,
      elsewhere: false,
      channels: [],
    } as Omit<ChannelReadStanding, "found">,
  };

  const turns = schema.createPostgresConversationReadToolStore(db);
  const door = {
    membership: async () => now.membership,
    slackMembership: async () => now.membership,
  };
  const tools = createConversationHandoffTools({
    turns,
    others: [
      conversationWorkTool({
        ...wireWorkFinding({
          db,
          events: schema.createPostgresSessionReader(db),
          consoleOrigin: null,
          readers: { settle: async () => {} },
          authorization: databasePolicy(db),
        }).deps,
        turns,
        people: createTurnPeople({ store: turns, door }),
      }),
    ],
    handing: schema.createPostgresConversationHandingStore(db, w.secretKey),
    handoffs: storeOf(db),
    agents: createAgentService({
      authorization: databasePolicy(db),
      store: schema.createPostgresAgentStore(db),
      catalog: testCatalog(),
      runtimes: TEST_RUNTIMES,
    }),
    // The agent may be called in a shared channel, and hands nothing on there.
    sharingOf: async (_turn, use) =>
      use === "hand_off" ? now.sharing : "internal",
    channelReads: { standing: async () => ({ ...now.reads, found: null }) },
    carriedAuthors: async () => [],
  });

  /** A tool as the api answers it, called by a turn's lease. */
  async function call(
    held: HeldTurn,
    tool: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolAnswer> {
    const answer = await tools.call({
      turnId: held.turnId,
      leaseId: held.leaseId as ConversationTurnLeaseId,
      runtimeId: held.runtimeId as ConversationRuntimeId,
      tool,
      args,
      requestId: randomUUID(),
    });
    if (answer.outcome !== "answered") throw new Error(answer.outcome);
    return { text: answer.text, isError: answer.is_error };
  }

  /** What `use` does in a turn that is running, by its lease. */
  async function within<T>(
    turnId: ConversationTurnId,
    use: (held: HeldTurn) => Promise<T>,
  ): Promise<T> {
    const { holder, release } = await followUpHeld(db, turnId);
    try {
      return await use({ ...holder, turnId });
    } finally {
      await release();
    }
  }

  return {
    now,
    receiver,
    sessions,
    call,
    within,

    handOff: (
      held: HeldTurn,
      agentId: string,
      args: Record<string, unknown> = {},
    ) =>
      call(held, HAND_OFF_TOOL, {
        agent_id: agentId,
        title: "The third quarter",
        request: "Add up the third quarter's sales.",
        ...args,
      }),

    given: () =>
      db
        .select()
        .from(schema.agentHandoffs)
        .where(eq(schema.agentHandoffs.workspaceId, workspaceId))
        .orderBy(asc(schema.agentHandoffs.createdAt)),

    /** The api's pass over the handoffs. */
    apiPass: () => passOf(db, sessions).runOnce(),

    /** The Slack role's pass over what came back to its threads. */
    wakes: () =>
      slackHandoffWakes({
        db,
        secretKey: w.secretKey,
        catalog: w.catalog,
        door: door as never,
        sharingOf: async () => now.sharing,
        logger: w.logger,
        claimMs: MINUTE,
      })({ deadline: Date.now() + 30_000 }),

    /** The other agent's turn ends with `result`. */
    async done(id: HandoffId, result = "It came to 412.") {
      const sessionId: SessionId = await receiverSessionOf(db, id);
      await endLastTurn(db, sessionId, "completed", { result });
    },

    /** A tool the other agent calls in the session it works in. */
    receiverCalls: async (
      id: HandoffId,
      tool: string,
      args: Record<string, unknown>,
    ) =>
      callSessionTool(
        db,
        { sessions },
        await receiverSessionOf(db, id),
        tool,
        args,
      ),
  };
}
