import { describe, expect, test } from "bun:test";
import { SLACK_INBOUND_MAX_ATTEMPTS } from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import { slackOwnershipLostNotice } from "./slack-prompts.ts";
import {
  continueOnMention,
  type MentionContinueDeps,
  runThreadCommand,
  slackWorkStatus,
  type ThreadCommandDeps,
} from "./slack-thread-commands.ts";

const CONSOLE = "https://werft.example";

describe("slackWorkStatus", () => {
  test.each([
    ["stopping", 0, "workStopped"],
    ["stopped", 0, "workStopped"],
    ["pausing", 0, "workPaused"],
    ["recovery_required", 0, "needsPersonRecovery"],
    ["active", 2, "statusNeedsInput"],
  ] as const)(
    "%s work with %i requests waiting says %s, whatever its turn does",
    (admission, pending, message) => {
      const [line, ...rest] = slackWorkStatus(
        {
          admission_state: admission,
          pause_reason: null,
          pending_request_count: pending,
          last_turn_cut_off: false,
          current_turn_id: "1",
          queued_turn_count: 0,
        },
        {
          on: { startedAt: new Date(0), run: 1 },
          lastEndedAt: null,
          lastInterrupted: false,
          muted: false,
        },
        new Date(0),
      );
      expect(line).toEqual(
        pending === 0 ? { message } : { message, count: pending },
      );
      expect(rest).toEqual([]);
    },
  );

  test("work that waits at its last save says when that was, not that a decision is needed", () => {
    const savedAt = new Date(1_000);
    expect(
      slackWorkStatus(
        {
          admission_state: "recovery_required",
          pause_reason: null,
          continues_from_save: {
            saved_at: savedAt.toISOString(),
            waits: true,
            unconfirmed_work: [],
          },
          pending_request_count: 0,
          last_turn_cut_off: false,
          current_turn_id: null,
          queued_turn_count: 1,
        },
        {
          on: null,
          lastEndedAt: new Date(0),
          lastInterrupted: false,
          muted: false,
        },
        new Date(2_000),
      ),
    ).toEqual([{ message: "statusWaitsAtSave", time: savedAt }]);
  });

  test.each([
    [false, "statusCutOff"],
    [true, "statusHeld"],
  ] as const)(
    "cut-off work whose last turn is interrupted: %p, says %s",
    (lastInterrupted, message) => {
      expect(
        slackWorkStatus(
          {
            admission_state: "active",
            pause_reason: null,
            pending_request_count: 0,
            last_turn_cut_off: true,
            current_turn_id: null,
            queued_turn_count: 0,
          },
          {
            on: null,
            lastEndedAt: new Date(0),
            lastInterrupted,
            muted: false,
          },
          new Date(0),
        ),
      ).toEqual([{ message }]);
    },
  );
});

/** A command's post in a DM thread, with work there or none. */
const postIn = (work: boolean, attempts = 1) => ({
  workspaceId: "workspace",
  agentId: "agent",
  installationId: "installation",
  claim: {
    slackAppId: "A0APP",
    appId: "app",
    agentId: "agent",
    teamId: "T0TEAM",
    attempts,
  },
  event: { channel: "D0DM", ts: "100.000200", user: "U0PERSON" },
  user: { id: "U0PERSON", team_id: "T0TEAM" } as never,
  threadTs: "100.000100",
  dm: true,
  route: work
    ? { link: { id: "link" }, sessionId: "session" }
    : { link: null, sessionId: null },
  ids: {},
});

/** `!status` in a DM thread with work, which the decision lets its writer read. */
function statusAsked(
  refusal: Error,
  decision: { outcome: string; reason_code?: string } = { outcome: "allow" },
) {
  const notices: unknown[] = [];
  const deps = {
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: "workspace",
        agentId: "agent",
        installationId: "installation",
      }),
    },
    bindings: {
      ensureDmBinding: async () => ({ mode: "on", status: "ready" }),
      resolveSlackChannel: async () => null,
    },
    links: { resolveLinkedSubject: async () => ({ status: "unlinked" }) },
    authorization: { authorize: async () => decision },
    buffer: {
      place: async () => ({
        rollout: "off",
        agentActive: true,
        channelState: "active",
      }),
    },
    sessions: {
      getSession: async () => {
        throw refusal;
      },
    },
    notices: {
      record: async (line: { notice: unknown }) => {
        notices.push(line.notice);
      },
    },
    logger: { info: () => {}, warn: () => {} },
    connectUrl: "",
  } as unknown as ThreadCommandDeps;
  const done = runThreadCommand(deps, { name: "status" }, postIn(true));
  return { notices, done };
}

describe("`!status` in a thread whose progress lines are muted", () => {
  const said = async (
    work: boolean,
    muted: boolean,
    turn: unknown,
  ): Promise<unknown[]> => {
    const notices: unknown[] = [];
    const deps = {
      threadConversations: {
        conversationOf: async () => ({ turn, muted }),
      },
      authorization: { authorize: async () => ({ outcome: "allow" }) },
      links: { resolveLinkedSubject: async () => ({ status: "unlinked" }) },
      buffer: {
        place: async () => ({
          rollout: "off",
          agentActive: true,
          channelState: "active",
        }),
      },
      bindings: {
        ensureDmBinding: async () => ({ mode: "on", status: "ready" }),
        resolveSlackChannel: async () => null,
      },
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: "workspace",
          agentId: "agent",
          installationId: "installation",
        }),
      },
      sessions: {
        getSession: async () => ({
          admission_state: "active",
          pause_reason: null,
          pending_request_count: 0,
          last_turn_cut_off: false,
          current_turn_id: null,
          queued_turn_count: 0,
        }),
      },
      sessionLinks: {
        statusOf: async () => ({
          on: null,
          lastEndedAt: null,
          lastInterrupted: false,
          muted,
        }),
      },
      notices: {
        record: async (line: { notice: unknown; more?: unknown[] }) => {
          notices.push(line.notice, ...(line.more ?? []));
        },
      },
      logger: { info: () => {}, warn: () => {} },
      connectUrl: "",
    } as unknown as ThreadCommandDeps;
    await runThreadCommand(deps, { name: "status" }, postIn(work));
    return notices;
  };
  const retrying = { message: "statusRetrying", count: 2 };
  const late = { message: "statusLate" };
  const waiting = { state: "waiting", seconds: 0, retrying: 2, late: true };

  test.each([
    ["a conversation's thread", false],
    ["a task's thread", true],
  ])(
    "%s names the try again and the lateness it was not told of",
    async (_name, work) => {
      expect(await said(work, true, waiting)).toEqual(
        expect.arrayContaining([retrying, late, { message: "statusMuted" }]),
      );
    },
  );

  test.each([
    ["a conversation's thread", false],
    ["a task's thread", true],
  ])(
    "%s that is not muted, which got the lines, says neither",
    async (_name, work) => {
      const told = await said(work, false, waiting);
      expect(told).not.toContainEqual(retrying);
      expect(told).not.toContainEqual(late);
    },
  );
});

describe("`!restart`", () => {
  const WAIT = {
    type: "wait",
    id: "w1",
    until: new Date(0),
    block: null,
    target: { kind: "pr_checks", pullRequestNumber: 7 },
  };
  const LOOK = {
    type: "follow_up",
    id: "f1",
    until: new Date(0),
    block: null,
  };

  function asked(
    went: unknown,
    {
      work = true,
      attempts = 1,
      items = [] as unknown[],
      handedOn = false,
    } = {},
  ) {
    const seen = {
      alone: [] as unknown[],
      thread: [] as unknown[],
      keys: [] as unknown[],
      handedOn: [] as unknown[],
    };
    const deps = {
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: "workspace",
          agentId: "agent",
          installationId: "installation",
        }),
      },
      bindings: {
        ensureDmBinding: async () => ({ mode: "on", status: "ready" }),
        resolveSlackChannel: async () => null,
      },
      links: { resolveLinkedSubject: async () => ({ status: "unlinked" }) },
      authorization: { authorize: async () => ({ outcome: "allow" }) },
      buffer: {
        place: async () => ({
          rollout: "on",
          agentActive: true,
          channelState: "active",
        }),
      },
      stops: {
        restart: async (_caller: unknown, id: string, input: unknown) => {
          seen.keys.push([id, input]);
          if (went instanceof Error) throw went;
          return went;
        },
      },
      restarts: { list: async () => [{ items }, { items: [WAIT, WAIT] }] },
      notices: {
        record: async (line: { notice: unknown }) => {
          seen.alone.push(line.notice);
        },
        recordInThread: async (line: Record<string, unknown>) => {
          const { notice, more, restarted, sessionLinkId } = line;
          seen.thread.push({ notice, more, restarted, sessionLinkId });
        },
        threadEntry: async (line: { notice: unknown }) => line.notice,
      },
      threadConversations: {
        stopHandedOn: async (_thread: unknown, by: string, line: unknown) => {
          seen.handedOn.push([by, line]);
          return handedOn;
        },
      },
      logger: { info: () => {}, warn: () => {} },
      connectUrl: "",
    } as unknown as ThreadCommandDeps;
    const done = runThreadCommand(
      deps,
      { name: "restart" },
      postIn(work, attempts),
    );
    return { seen, done };
  }

  test("the thread hears once what it stopped, what it left undone and each wait it ended, the last restart's alone", async () => {
    const { seen, done } = asked(
      { outcome: "restarted", interrupted: true, cancelled: 2, closed: false },
      { items: [WAIT, LOOK] },
    );
    expect(await done).toBe(true);
    expect(seen.keys).toEqual([
      ["session", { idempotencyKey: "slack-cmd:T0TEAM:D0DM:100.000200" }],
    ]);
    expect(seen.thread).toEqual([
      {
        notice: { message: "restarted" },
        more: [
          { message: "restartStoppedTurn" },
          { message: "restartCancelled", count: 2 },
          { message: "restartEnded", count: 2 },
        ],
        restarted: {
          sessionId: "session",
          items: [WAIT, { ...LOOK, target: null }],
        },
        // A muted thread hears it too.
        sessionLinkId: null,
      },
    ]);
    expect(seen.alone).toEqual([]);
  });

  test("with nothing running, waiting or ended, the line says only that it started over", async () => {
    const { seen, done } = asked({
      outcome: "restarted",
      interrupted: false,
      cancelled: 0,
      closed: false,
    });
    await done;
    expect(seen.thread).toMatchObject([
      { notice: { message: "restarted" }, more: [] },
    ]);
  });

  test.each([
    ["kept", "restartUnsavedKept"],
    ["lost", "restartUnsavedLost"],
  ] as const)(
    "the line says of work that is not saved that its files are %s",
    async (unsaved, message) => {
      const { seen, done } = asked({
        outcome: "restarted",
        interrupted: false,
        cancelled: 0,
        closed: false,
        unsaved,
      });
      await done;
      expect(seen.keys).toEqual([
        ["session", { idempotencyKey: "slack-cmd:T0TEAM:D0DM:100.000200" }],
      ]);
      expect(seen.thread).toMatchObject([
        { notice: { message: "restarted" }, more: [{ message }] },
      ]);
    },
  );

  test("a task that had not begun is told closed, not started over", async () => {
    const { seen, done } = asked(
      {
        outcome: "restarted",
        interrupted: false,
        cancelled: 1,
        closed: true,
      },
      { items: [WAIT] },
    );
    await done;
    expect(seen.thread).toMatchObject([
      {
        notice: { message: "taskStoppedBeforeStart" },
        more: [{ message: "restartEnded", count: 1 }],
        restarted: { items: [WAIT] },
      },
    ]);
  });

  test("a thread with no work tells its writer alone, and asks no session", async () => {
    const { seen, done } = asked(null, { work: false });
    expect(await done).toBe(true);
    expect(seen).toMatchObject({
      alone: [{ message: "restartNothing" }],
      thread: [],
      keys: [],
    });
  });

  test("a thread with no work but some handed on for the writer stops that, its line written with the stop", async () => {
    const { seen, done } = asked(null, { work: false, handedOn: true });
    expect(await done).toBe(true);
    expect(seen).toEqual({
      alone: [],
      thread: [],
      keys: [],
      handedOn: [["U0PERSON", { message: "sessionStopped" }]],
    });
  });

  test("work that starts over stops what was handed on with it, which has no line of its own", async () => {
    const { seen, done } = asked(
      {
        outcome: "restarted",
        interrupted: false,
        cancelled: 0,
        closed: false,
      },
      { handedOn: true },
    );
    await done;
    expect(seen.handedOn).toEqual([["U0PERSON", null]]);
    expect(seen.thread).toMatchObject([{ notice: { message: "restarted" } }]);
  });

  test.each([
    ["not_permitted", "restartNotPermitted"],
    ["view_only", "workViewOnly"],
    ["restricted", "restrictedByAdmin"],
    ["closed", "restartClosed"],
    ["recovery_required", "needsPersonRecovery"],
  ])(
    "%s tells its writer alone why, and is no input",
    async (outcome, message) => {
      const { seen, done } = asked({ outcome });
      expect(await done).toBe(true);
      expect(seen.alone).toEqual([{ message }]);
      expect(seen.thread).toEqual([]);
      // Work that did not start over leaves what was handed on going too.
      expect(seen.handedOn).toEqual([]);
    },
  );

  test("a failure that may clear is tried again unsaid, and told on the last try", async () => {
    const down = new Error("the database is gone");
    const early = asked(down);
    await expect(early.done).rejects.toBe(down);
    expect(early.seen.alone).toEqual([]);
    const last = asked(down, { attempts: SLACK_INBOUND_MAX_ATTEMPTS });
    await expect(last.done).rejects.toBe(down);
    expect(last.seen.alone).toEqual([{ message: "stopGaveUp" }]);
  });

  test("a refusal waiting cannot clear is told at once and not tried again", async () => {
    const { seen, done } = asked(
      new SessionServiceError("IDEMPOTENCY_CONFLICT", "no"),
    );
    expect(await done).toBe(true);
    expect(seen.alone).toEqual([{ message: "stopFailed" }]);
  });
});

describe("`!status` of work its session then refuses", () => {
  test("a refusal says only that the writer can't see it", async () => {
    const { notices, done } = statusAsked(
      new SessionServiceError("FORBIDDEN", "no"),
    );
    expect(await done).toBe(true);
    expect(notices).toEqual([{ message: "statusNoRead" }]);
  });

  test.each([
    [
      "a session error worth a retry",
      new SessionServiceError("BACKEND_UNAVAILABLE", "later"),
    ],
    ["an error of no session", new Error("storage is down")],
  ])("%s is thrown to the inbox, and nothing is told", async (_name, error) => {
    const { notices, done } = statusAsked(error);
    await expect(done).rejects.toBe(error);
    expect(notices).toEqual([]);
  });
});

describe("`!status` of work the decision refuses to read", () => {
  test.each([
    ["a disabled linked account", "disabled"],
    ["an account whose role cannot read", "role"],
  ])(
    "%s is told only that it can't see it: no status line, no link",
    async (_name, reason) => {
      const { notices, done } = statusAsked(new Error("not read"), {
        outcome: "deny",
        reason_code: reason,
      });
      expect(await done).toBe(true);
      expect(notices).toEqual([{ message: "statusNoRead" }]);
    },
  );

  test.each([
    ["a person of another organization", "external_user", "membersOnly"],
    ["an account to link", "unlinked", "connect"],
  ])(
    "%s is told what the decision says, not that it can't see it",
    async (_name, reason, message) => {
      const { notices, done } = statusAsked(new Error("not read"), {
        outcome: "deny",
        reason_code: reason,
      });
      expect(await done).toBe(true);
      expect(notices).toEqual([expect.objectContaining({ message })]);
    },
  );

  test("a decision that failed is thrown to the inbox for a retry, and nothing is told", async () => {
    const { notices, done } = statusAsked(new Error("not read"), {
      outcome: "deny",
      reason_code: "error",
    });
    await expect(done).rejects.toThrow(/decision failed/);
    expect(notices).toEqual([]);
  });
});

/** A bare mention in the thread of a cut-off turn whose notice is posted. */
async function bareMention(
  options: {
    refusal?: Error;
    updateFails?: boolean;
    connectUrl?: string;
    route?: Parameters<typeof continueOnMention>[1];
    cutOff?: "none" | "unposted";
  } = {},
) {
  const seen = {
    continued: 0,
    labelled: [] as unknown[],
    updates: [] as unknown[],
    notices: [] as unknown[][],
    logged: [] as { message: string; fields: unknown }[],
  };
  const log = (message: string, fields?: unknown) => {
    seen.logged.push({ message, fields });
  };
  const deps: MentionContinueDeps = {
    sessionLinks: {
      cutOffTurn: async () =>
        options.cutOff === "none"
          ? null
          : {
              turnId: 7,
              reason: "worker_gone",
              notice:
                options.cutOff === "unposted"
                  ? null
                  : { ts: "100.000150", locale: "en" },
            },
    },
    sessions: {
      continueTurn: async () => {
        seen.continued += 1;
        if (options.refusal !== undefined) throw options.refusal;
        return undefined as never;
      },
    },
    outbox: {
      aiLabelFor: async (turn) => {
        seen.labelled.push(turn);
        return { requestedBy: "Ada" };
      },
    },
    slack: {
      updateMessage: async (_token, update) => {
        if (options.updateFails) throw new Error("message_not_found");
        seen.updates.push(update);
      },
    },
    logger: { info: log, warn: log },
    connectUrl: options.connectUrl ?? `${CONSOLE}/connect`,
  };
  const done = continueOnMention(
    deps,
    options.route ?? { link: { id: "link" }, sessionId: "session" },
    {
      decision: {
        status: "decided",
        workspaceId: "workspace",
        installationId: "installation",
        actorUserId: "user",
        subject: { surface: {} },
      } as never,
      requestId: "request",
      agentId: "agent",
      event: { channel: "C0OPS" },
      botToken: "bot",
      ids: {},
      notice: async (...line) => {
        seen.notices.push(line);
      },
      message: "",
    },
  );
  return { seen, done };
}

describe("continueOnMention", () => {
  test.each([
    ["a thread with no link", { route: { link: null, sessionId: "session" } }],
    [
      "a link with no session yet",
      { route: { link: { id: "link" }, sessionId: null } },
    ],
  ])("%s goes on from nothing", async (_name, options) => {
    const { seen, done } = await bareMention(options);
    await done;
    expect(seen.continued).toBe(0);
    expect(seen.updates).toEqual([]);
  });

  test("a session with no cut-off turn ends quietly, with nothing to retry", async () => {
    const { seen, done } = await bareMention({ cutOff: "none" });
    await done;
    expect(seen.continued).toBe(0);
    expect(seen.notices).toEqual([]);
  });

  test("a cut-off turn whose notice is not posted yet is gone on from, with nothing redrawn", async () => {
    const { seen, done } = await bareMention({ cutOff: "unposted" });
    await done;
    expect(seen.continued).toBe(1);
    expect(seen.updates).toEqual([]);
  });

  test.each([
    [
      "a session error worth a retry",
      new SessionServiceError("BACKEND_UNAVAILABLE", "later"),
    ],
    ["an error of no session", new Error("storage is down")],
  ])("%s is thrown to the inbox, which retries", async (_name, refusal) => {
    const { seen, done } = await bareMention({ refusal });
    await expect(done).rejects.toBe(refusal);
    expect(seen.notices).toEqual([]);
    expect(seen.updates).toEqual([]);
  });

  test("a turn another press already made is superseded: the notice is redrawn and nobody is told", async () => {
    const { seen, done } = await bareMention({
      refusal: new SessionServiceError("CONTROL_SUPERSEDED", "already"),
    });
    await done;
    expect(seen.logged.at(-1)?.fields).toEqual({ outcome: "superseded" });
    expect(seen.updates).toHaveLength(1);
    expect(seen.notices).toEqual([]);
  });

  test("a refusal tells the writer it failed and leaves the notice with its button", async () => {
    const { seen, done } = await bareMention({
      refusal: new SessionServiceError("FORBIDDEN", "no"),
    });
    await done;
    expect(seen.notices).toEqual([["failed", { message: "failed" }]]);
    expect(seen.updates).toEqual([]);
  });

  test("a turn whose message changed since tells the writer which and leaves the notice with its button", async () => {
    for (const [refusal, message] of [
      [
        new SessionServiceError("REQUEST_STALE", "edited", undefined, {
          reason_code: "source_edited",
        }),
        "continueEdited",
      ],
      [new SessionServiceError("SOURCE_DELETED", "deleted"), "continueDeleted"],
      [
        new SessionServiceError("FORBIDDEN", "view", undefined, {
          reason_code: "share_view_only",
        }),
        "workViewOnly",
      ],
    ] as const) {
      const { seen, done } = await bareMention({ refusal });
      await done;
      expect(seen.notices).toEqual([["failed", { message }]]);
      expect(seen.updates).toEqual([]);
    }
  });

  test("a notice Slack will not update leaves the turn going and only warns", async () => {
    const { seen, done } = await bareMention({ updateFails: true });
    await done;
    expect(seen.logged.map((line) => line.message)).toContain(
      "Slack notice update failed",
    );
    expect(seen.logged.at(-1)?.fields).toEqual({ outcome: "continued" });
    expect(seen.notices).toEqual([]);
  });

  test("the redrawn notice says why the turn was cut off, names who asked, and links the console where there is one", async () => {
    for (const [connectUrl, link] of [
      // Only the console's origin goes into the link, no userinfo or path.
      [
        "https://ops@werft.example/connect",
        { linkUrl: `${CONSOLE}/sessions/session` },
      ],
      ["", {}],
    ] as const) {
      const { seen, done } = await bareMention({ connectUrl });
      await done;
      const words = slackOwnershipLostNotice({
        locale: "en",
        sessionId: "session",
        turnId: 7,
        reason: "worker_gone",
        continued: true,
        ...link,
      });
      expect(seen.labelled).toEqual([
        { agentId: "agent", sessionId: "session", turnId: 7 },
      ]);
      expect(seen.updates).toEqual([
        {
          channelId: "C0OPS",
          ts: "100.000150",
          text: words.text,
          blocks: [
            ...words.blocks,
            {
              type: "context",
              elements: [
                { type: "plain_text", text: "Requested by Ada", emoji: false },
              ],
            },
          ],
        },
      ]);
    }
  });
});
