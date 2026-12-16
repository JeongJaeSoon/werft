import { describe, expect, test } from "bun:test";
import type {
  SlackEventAgent,
  SurfaceAgentAccountState,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { createSlackGuestPauseHandler } from "./slack-channel-guest-pause.ts";
import type { ChannelGuests } from "./slack-channel-guests.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000a2";
const INSTALL = "019a0000-0000-7000-8000-0000000000a3";
const CHANNEL = "C0GUEST";

const resolved: SlackEventAgent = {
  status: "resolved",
  workspaceId: WORKSPACE,
  agentId: AGENT,
  identity: { id: "019a0000-0000-7000-8000-0000000000b1", revision: 1 },
  installationId: INSTALL,
  botUserId: "U0BOT",
  credentialRef: "ref",
  allowedBotUserIds: [],
  werftBotUserIds: [],
};

const claim = (event: Record<string, unknown>) =>
  ({
    id: "019a0000-0000-7000-8000-0000000000b2",
    appId: "A0APP",
    teamId: "T0TEAM",
    agentId: AGENT,
    workspaceId: WORKSPACE,
    slackAppId: "019a0000-0000-7000-8000-0000000000d1",
    payload: { event },
  }) as unknown as SurfaceInboundClaim;

const joined = claim({ type: "member_joined_channel", channel: CHANNEL });
const left = claim({ type: "member_left_channel", channel: CHANNEL });

function setup(input: {
  account: SurfaceAgentAccountState | null;
  guests: ChannelGuests;
  settled?: Promise<void>;
  failing?: boolean;
}) {
  const steps: string[] = [];
  const warned: unknown[] = [];
  let account = input.account;
  const handler = createSlackGuestPauseHandler({
    agents: { resolveSlackEvent: async () => resolved },
    pauses: {
      async agentAccountOf(channel) {
        steps.push(`account ${channel.channelId}`);
        if (input.failing) throw new Error("storage");
        return account;
      },
      async pause() {
        steps.push("pause");
        if (account?.on && account.guestPausedAt === null) {
          account = { ...account, guestPausedAt: new Date() };
          return "paused";
        }
        return "not_on";
      },
      async guestsLeft() {
        steps.push("guests left");
        return account?.guestPausedAt ? "told" : "not_paused";
      },
    },
    async guests(question) {
      steps.push(`guests ${question.teamId}/${question.channelId}`);
      return input.guests;
    },
    async membersSettled() {
      steps.push("settle");
      await input.settled;
    },
    logger: { warn: (_message, fields) => warned.push(fields) },
    settleMs: 20,
    next: async (event) => {
      steps.push(`next ${(event.payload.event as { type: string }).type}`);
      return { status: "processed" } as never;
    },
  });
  return { handler, steps, warned };
}

const on = { on: true, guestPausedAt: null };
const paused = { on: true, guestPausedAt: new Date("2026-12-16T09:00:00Z") };

describe("createSlackGuestPauseHandler", () => {
  test("a guest joining a channel whose account is on pauses it, once the member list is read, after the event went on", async () => {
    const t = setup({ account: on, guests: "present" });
    expect(await t.handler(joined)).toEqual({ status: "processed" } as never);
    expect(t.steps).toEqual([
      "next member_joined_channel",
      `account ${CHANNEL}`,
      "settle",
      `guests T0TEAM/${CHANNEL}`,
      "pause",
    ]);
  });

  test("unknown neither pauses nor tells, on a join or a leave", async () => {
    for (const [account, event] of [
      [on, joined],
      [paused, left],
    ] as const) {
      const t = setup({ account, guests: "unknown" });
      await t.handler(event);
      expect(t.steps).not.toContain("pause");
      expect(t.steps).not.toContain("guests left");
      expect(t.steps.at(-1)).toBe(`guests T0TEAM/${CHANNEL}`);
    }
  });

  test("the last guest leaving a paused channel tells the admins; no guest in an account that is on is no news", async () => {
    const leaving = setup({ account: paused, guests: "absent" });
    await leaving.handler(left);
    expect(leaving.steps.at(-1)).toBe("guests left");

    const quiet = setup({ account: on, guests: "absent" });
    await quiet.handler(joined);
    expect(quiet.steps).not.toContain("pause");
    expect(quiet.steps).not.toContain("guests left");
  });

  test("a guest still there after a leave keeps the pause and tells no one", async () => {
    const t = setup({ account: paused, guests: "present" });
    await t.handler(left);
    expect(t.steps).not.toContain("pause");
    expect(t.steps).not.toContain("guests left");
  });

  test("a join to a paused channel, an account that is off and a channel with no binding ask nothing of Slack", async () => {
    for (const [account, event] of [
      [paused, joined],
      [{ on: false, guestPausedAt: null }, joined],
      [{ on: false, guestPausedAt: null }, left],
      [null, joined],
    ] as const) {
      const t = setup({ account, guests: "present" });
      await t.handler(event);
      expect(t.steps).toEqual([
        `next ${(event.payload.event as { type: string }).type}`,
        `account ${CHANNEL}`,
      ]);
    }
  });

  test("a member list still being read is waited for no longer than the cap", async () => {
    const t = setup({
      account: on,
      guests: "present",
      settled: new Promise<void>(() => {}),
    });
    await t.handler(joined);
    expect(t.steps.at(-1)).toBe("pause");
  });

  test("a failure is logged and the event's own answer stands", async () => {
    const t = setup({ account: on, guests: "present", failing: true });
    expect(await t.handler(joined)).toEqual({ status: "processed" } as never);
    expect(t.warned).toEqual([
      {
        event: "slack.guest_pause.failed",
        channel_id: CHANNEL,
        error: "Error",
      },
    ]);
  });

  test("any other event goes on untouched", async () => {
    const t = setup({ account: on, guests: "present" });
    await t.handler(claim({ type: "message", channel: CHANNEL }));
    await t.handler(claim({ type: "channel_left", channel: CHANNEL }));
    expect(t.steps).toEqual(["next message", "next channel_left"]);
  });
});
