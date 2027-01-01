import { describe, expect, test } from "bun:test";
import type { SurfaceInboundClaim } from "@werft-ai/platform";
import { createSlackSessionHandler } from "./slack-session-handler.ts";

const WENT_ON = "went on to judge the post";

/** The handler up to who wrote: to go on past that, it reads a binding. */
async function receive(user: Record<string, unknown>) {
  const told: unknown[] = [];
  const nothing = async () => null;
  const handler = createSlackSessionHandler({
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: "ws",
        agentId: "agent",
        identity: { id: "id", revision: 1 },
        installationId: "inst",
        botUserId: "U0BOT",
        allowedBotUserIds: [],
        werftBotUserIds: [],
      }),
    },
    sessionLinks: { closedSessions: async () => [] },
    threadSessions: { route: async () => ({ link: null, sessionId: null }) },
    inbox: { followers: async () => [] },
    buffer: {
      place: async () => ({
        rollout: "on",
        agentActive: true,
        channelState: "active",
      }),
    },
    bindings: {
      ensureDmBinding: async () => ({
        status: "ready",
        mode: "on",
        listen: "free",
        channelKind: "dm",
      }),
      resolveSlackChannel: () => {
        throw new Error(WENT_ON);
      },
    },
    stops: {
      stoppedBefore: async () => false,
      madeBefore: async () => false,
    },
    boundReplies: {
      stoppedWork: nothing,
      waitsForPerson: async () => false,
      hiddenWork: nothing,
      hiddenByAdmin: nothing,
      heldSince: nothing,
      holdFrom: async () => {},
      deletedPosts: async () => [],
      answeredUnasked: async () => false,
      takenByTurn: async () => false,
      engagedBefore: async () => false,
    },
    agentDetails: { get: nothing },
    links: { resolveLinkedSubject: async () => ({ status: "unlinked" }) },
    slack: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: "T1",
        ...user,
      }),
    },
    botToken: async () => "a bot's",
    notices: {
      record: async (line: unknown) => {
        told.push(line);
      },
      recordInThread: async (line: unknown) => {
        told.push(line);
      },
    },
    logger: { info() {}, warn() {} },
  } as never);
  await handler({
    id: "row-1",
    eventId: "Ev1",
    appId: "A1",
    teamId: "T1",
    agentId: "agent",
    workspaceId: "ws",
    slackAppId: "sa",
    attempts: 1,
    payload: {
      event: {
        type: "message",
        channel: "D1",
        channel_type: "im",
        ts: "1795962866.000001",
        user: "U1",
        text: "sum up the deploys",
      },
    },
  } as unknown as SurfaceInboundClaim);
  return told;
}

test("a bot's post that names no bot starts nothing, and nobody is told to connect an account", async () => {
  expect(await receive({ is_bot: true })).toEqual([]);
});

describe("a DM a Slack task sends as the person who made it", () => {
  test("[보안] starts nothing and tells nobody once their Slack account is deactivated", async () => {
    expect(await receive({ deleted: true })).toEqual([]);
  });

  test("is judged as any other while it is active", async () => {
    for (const user of [{ deleted: false }, { is_bot: false }, {}]) {
      await expect(receive(user)).rejects.toThrow(WENT_ON);
    }
  });
});
