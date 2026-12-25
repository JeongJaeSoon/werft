import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  SessionServiceError,
  type SessionStop,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import type { SlackNoticeRecord } from "./slack-notice-sink.ts";
import { createSlackSessionStoppedHandler } from "./slack-session-stopped.ts";

type Stopped = Awaited<ReturnType<SessionStop["stop"]>>;

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const INSTALLATION = randomUUID();
const THREAD = "1782234671.392669";
const PRESSED = {
  type: "agent_session_stopped",
  channel: "C0WORK",
  thread_ts: THREAD,
  user: "U0PRESSER",
  streaming_message_ts: [],
  event_ts: "1783536983.783769",
};

function claimOf(event: Record<string, unknown>, attempts = 1) {
  return {
    id: randomUUID(),
    attempts,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    slackAppId: "app-row",
    teamId: "T0TEAM",
    appId: "A0APP",
    eventId: "Ev0STOP",
    payload: { event },
  } as unknown as SurfaceInboundClaim;
}

function harness(
  options: {
    stopped?: Stopped;
    fails?: Error;
    session?: string | null;
    revoked?: boolean;
    decision?: "allow" | "deny";
  } = {},
) {
  const stops: {
    by: string | null | undefined;
    session: string;
    key: string;
  }[] = [];
  const told: SlackNoticeRecord[] = [];
  const passed: unknown[] = [];
  const routed: string[] = [];
  const handle = createSlackSessionStoppedHandler({
    agents: {
      resolveSlackEvent: async () =>
        ({
          status: "resolved",
          workspaceId: WORKSPACE,
          agentId: AGENT,
          installationId: INSTALLATION,
          botUserId: "U0BOT",
        }) as never,
    },
    links: {
      resolveLinkedSubject: async () =>
        ({
          status: "linked",
          userId: "user-1",
          workspaceId: WORKSPACE,
          linkedAccount: { id: "link-1", revision: 1 },
        }) as never,
    },
    bindings: {
      resolveSlackChannel: async () =>
        ({
          id: "binding-1",
          agentId: AGENT,
          mode: "on",
          channelKind: "public_channel",
          ceiling: { actions: ["session.submit"], disclosure: "summary" },
        }) as never,
      findPendingApproval: async () => null,
      findLiveSlackChannel: async () => null,
    },
    authorization: {
      authorize: async () =>
        (options.decision === "deny"
          ? { outcome: "deny", reason_code: "surface_ceiling" }
          : { outcome: "allow", reason_code: "allowed" }) as never,
    },
    threadSessions: {
      route: async (_installation, surfaceRef) => {
        routed.push(surfaceRef);
        return options.revoked === true
          ? "revoked"
          : {
              link: null,
              sessionId:
                options.session === undefined ? "session-1" : options.session,
            };
      },
    },
    stops: {
      stop: async (caller, session, { idempotencyKey }) => {
        stops.push({
          by: caller.actor?.userId,
          session,
          key: idempotencyKey,
        });
        if (options.fails !== undefined) throw options.fails;
        return (
          options.stopped ?? {
            outcome: "stopped",
            interrupted: true,
            cancelled: 0,
            closed: false,
          }
        );
      },
    },
    notices: {
      record: async (notice) => {
        told.push(notice);
      },
    },
    slack: {
      userInfo: async (_credential, id) => ({ id, team_id: "T0TEAM" }) as never,
    },
    botToken: async () => "bot-credential",
    connectUrl: "https://console.example.test/connect",
    logger: { info() {}, warn() {} },
    next: async (claim) => {
      passed.push(claim.payload);
    },
  });
  return { handle, stops, told, passed, routed };
}

describe("Slack's own stop button on a thread at work", () => {
  test("stops the thread's session for whoever pressed it, one stop however often Slack tells it", async () => {
    const h = harness();
    await h.handle(claimOf(PRESSED));
    await h.handle(claimOf(PRESSED, 2));
    const stop = {
      by: "user-1",
      session: "session-1",
      key: "slack-stop:button:Ev0STOP",
    };
    expect(h.stops).toEqual([stop, stop]);
    expect(h.routed[0]).toBe(`C0WORK:${THREAD}`);
    // The progress message says who stopped it.
    expect(h.told).toEqual([]);
    expect(h.passed).toEqual([]);
  });

  test("stops a DM's work the same", async () => {
    const h = harness();
    await h.handle(claimOf({ ...PRESSED, channel: "D0WORK" }));
    expect(h.routed).toEqual([`D0WORK:${THREAD}`]);
    expect(h.stops).toHaveLength(1);
    expect(h.told).toEqual([]);
  });

  test("[보안] someone who may not stop it is told so alone, and the work goes on", async () => {
    const h = harness({ stopped: { outcome: "not_permitted" } });
    await h.handle(claimOf(PRESSED));
    expect(h.told).toMatchObject([
      {
        slackUserId: "U0PRESSER",
        channelId: "C0WORK",
        threadTs: THREAD,
        notice: { message: "stopNotPermitted" },
      },
    ]);
    // Nothing of the press goes on to become the work's input.
    expect(h.passed).toEqual([]);
  });

  test("[보안] one the channel's rules refuse stops nothing", async () => {
    const h = harness({ decision: "deny" });
    await h.handle(claimOf(PRESSED));
    expect(h.stops).toEqual([]);
    expect(h.told).toHaveLength(1);
  });

  test("a short answer with no work behind it, and work at rest, have nothing to stop", async () => {
    const answer = harness({ session: null });
    await answer.handle(claimOf(PRESSED));
    expect(answer.stops).toEqual([]);
    const resting = harness({ stopped: { outcome: "nothing_running" } });
    await resting.handle(claimOf(PRESSED));
    for (const { told } of [answer, resting]) {
      expect(told).toMatchObject([{ notice: { message: "nothingToStop" } }]);
    }
  });

  test("a failure that may clear is tried again and told on the last try; one that cannot is told at once", async () => {
    const passing = harness({ fails: new Error("the database is away") });
    await expect(passing.handle(claimOf(PRESSED))).rejects.toThrow();
    expect(passing.told).toEqual([]);
    await expect(passing.handle(claimOf(PRESSED, 99))).rejects.toThrow();
    expect(passing.told).toMatchObject([{ notice: { message: "stopGaveUp" } }]);
    const final = harness({
      fails: new SessionServiceError("NOT_FOUND", "gone"),
    });
    await final.handle(claimOf(PRESSED));
    expect(final.told).toMatchObject([{ notice: { message: "stopFailed" } }]);
  });

  test("a thread the agent was taken out of, and an event that names no thread, do nothing", async () => {
    const h = harness({ revoked: true });
    await h.handle(claimOf(PRESSED));
    await h.handle(claimOf({ ...PRESSED, thread_ts: undefined }));
    expect([h.stops, h.told, h.passed]).toEqual([[], [], []]);
  });

  test("any other event goes on to the next handler", async () => {
    const h = harness();
    await h.handle(claimOf({ type: "message", channel: "C0WORK" }));
    expect(h.passed).toHaveLength(1);
    expect(h.stops).toEqual([]);
  });
});

describe("an emoji that stops, on a message of the work", () => {
  const PUT_ON = { ...PRESSED, emoji: true };

  test("is the same stop, for whoever put it on", async () => {
    const h = harness();
    await h.handle(claimOf(PUT_ON));
    expect(h.stops).toMatchObject([{ by: "user-1", session: "session-1" }]);
  });

  test("[보안] someone who may not stop it is told so alone", async () => {
    const h = harness({ stopped: { outcome: "not_permitted" } });
    await h.handle(claimOf(PUT_ON));
    expect(h.told).toMatchObject([
      { slackUserId: "U0PRESSER", notice: { message: "stopNotPermitted" } },
    ]);
  });

  test("does and says nothing where nothing is at work", async () => {
    const answer = harness({ session: null });
    await answer.handle(claimOf(PUT_ON));
    const resting = harness({ stopped: { outcome: "nothing_running" } });
    await resting.handle(claimOf(PUT_ON));
    expect([answer.told, resting.told]).toEqual([[], []]);
  });
});
