import { beforeEach, describe, expect, test } from "bun:test";
import type { ConversationInputId } from "@werft-ai/contracts";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxDue,
  SurfaceOutboxEntry,
  SurfaceOutboxStore,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import type { RowDelivery } from "./outbox-delivery.ts";
import {
  createSlackEnqueueErrors,
  type SlackEnqueueErrors,
} from "./slack-enqueue-each.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { SLACK_OUTBOX_MESSAGES } from "./slack-outbox-render.ts";

// A post that throws as it is put in the outbox is ended on its own, over the
// passes of a store that keeps its rows as the real one does: by their keys.

const WORDS = "What only the thread may read.";
const SECOND = 1_000;
const HOUR = 60 * 60 * SECOND;

const place = (link: string) => ({
  workspaceId: "ws-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "install-1",
  locale: null,
  sessionLinkId: link,
  sessionId: `session-${link}`,
  channelId: "C0ROOM",
  threadTs: `1700000000.${link}`,
});

const turn = (
  link: string,
  turnId = 1,
  over: Partial<SurfaceUnansweredTurn> = {},
): SurfaceUnansweredTurn => ({
  ...place(link),
  turnId,
  sources: null,
  state: "completed",
  requesterSlackUserId: null,
  events: [{ type: "assistant", payload: { text: `${WORDS} ${link}` } }],
  ...over,
});

let now: number;
let errors: SlackEnqueueErrors;
/** Every row put in, by its key. */
let rows: Map<string, SurfaceOutboxEntry>;
let queuedAt: Map<string, number>;
let leasedUntil: Map<string, number>;
let sent: Set<string>;
let tries: string[];
let logged: string[];
/** The keys whose words cannot be put in, and what they throw. */
let throwing: Set<string>;
let error: Error;

beforeEach(() => {
  now = 0;
  errors = createSlackEnqueueErrors();
  rows = new Map();
  queuedAt = new Map();
  leasedUntil = new Map();
  sent = new Set();
  tries = [];
  logged = [];
  throwing = new Set();
  error = new Error(`params: ${WORDS}`);
});

/** A row another flow puts in the thread of `link`, not through a step. */
function queueDirectly(key: string, link: string) {
  queuedAt.set(key, now);
  rows.set(key, {
    ...place(link),
    appId: "app-1",
    kind: "conversation_reply",
    surfaceUserId: null,
    body: { text: key },
    dedupeKey: key,
  });
}

/** The due ones of `turns`, as the store reads them. */
const answersOf =
  (turns: SurfaceUnansweredTurn[]): SurfaceOutboxDue["unansweredTurns"] =>
  async (limit) =>
    turns
      .filter(
        (due) =>
          !rows.has(
            `${due.state === "completed" ? "reply" : "failure"}:${due.sessionLinkId}:${due.turnId}`,
          ),
      )
      .slice(0, limit);

async function pass(
  due: Partial<SurfaceOutboxDue>,
  {
    batchSize = 10,
    storeDown = () => false,
  }: { batchSize?: number; storeDown?: (thrown: unknown) => boolean } = {},
) {
  const posted: string[] = [];
  const send = async ({ row, begin }: Parameters<RowDelivery["direct"]>[0]) => {
    await begin();
    posted.push(row.dedupeKey);
    sent.add(row.dedupeKey);
    return { kind: "sent" as const, ref: "1700000000.000200" };
  };
  const log = (message: string, fields?: Record<string, unknown>) =>
    void logged.push(`${message} ${JSON.stringify(fields)}`);
  const outbox: SurfaceOutboxStore = {
    enqueue: async (entry) => {
      if (!entry.givenUp) tries.push(entry.dedupeKey);
      if (throwing.has(entry.dedupeKey) && !entry.givenUp) throw error;
      if (rows.has(entry.dedupeKey)) return "duplicate";
      rows.set(entry.dedupeKey, entry);
      queuedAt.set(entry.dedupeKey, now);
      return "enqueued";
    },
    readerLocale: async () => null,
    advanceAnswered: async () => 0,
    closeFinishedLinks: async () => 0,
    unpostedInstructions: async () => [],
    unmirroredInputs: async () => [],
    dropInputMirror: async () => false,
    unansweredTurns: async () => [],
    afterTurnReplies: async () => [],
    promptCard: async () => null,
    progressLink: async () => null,
    postedCard: async () => null,
    unpromptedRequests: async () => [],
    unpromptedOwnerRequests: async () => [],
    expireSending: async () => [],
    closeUnaddressed: async () => [],
    closeOverdueHeld: async () => 0,
    matchMirrorEcho: async () => "no_candidate",
    untoldUncertain: async () => [],
    claim: async () => {
      const batch = [...rows.values()].filter(
        (row) =>
          !row.givenUp &&
          !sent.has(row.dedupeKey) &&
          (leasedUntil.get(row.dedupeKey) ?? 0) <= now,
      );
      for (const row of batch) {
        leasedUntil.set(row.dedupeKey, now + 30 * SECOND);
      }
      return batch.map(
        (row): SurfaceOutboxClaim => ({
          ...row,
          id: row.dedupeKey,
          claimToken: crypto.randomUUID(),
          attempts: 1,
          queuedForMs: now - (queuedAt.get(row.dedupeKey) ?? 0),
        }),
      );
    },
    beginSend: async () => true,
    settle: async () => true,
    ...due,
  };
  const failed = await drainSlackOutbox({
    outbox,
    slack: {
      openDirectMessage: async () => "D0PERSON",
    } as unknown as Parameters<typeof drainSlackOutbox>[0]["slack"],
    botToken: async () => crypto.randomUUID(),
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async () => "internal",
    storeDown,
    logger: { info: log, warn: log },
    consoleOrigin: null,
    batchSize,
    leaseMs: 30 * SECOND,
    deadline: now + SECOND,
    enqueueErrors: errors,
    now: () => now,
  }).then(
    () => null,
    (thrown: unknown) => thrown,
  );
  return { posted, failed };
}

/** Passes every ten seconds until `key` is given up on; when it was tried. */
async function untilGivenUp(key: string, due: Partial<SurfaceOutboxDue>) {
  const at: number[] = [];
  while (!rows.has(key)) {
    if (now > 2 * HOUR) throw new Error(`${key} is still tried`);
    const before = tries.filter((tried) => tried === key).length;
    expect((await pass(due)).failed).toBeNull();
    if (tries.filter((tried) => tried === key).length > before) at.push(now);
    now += 10 * SECOND;
  }
  return at;
}

describe("a post that throws as it is queued", () => {
  test("leaves the rest to go in that pass, and what is queued to go out", async () => {
    rows.set("queued", {
      ...place("q"),
      appId: "app-1",
      kind: "failure_notice",
      surfaceUserId: null,
      body: { text: "queued before", tells: "failed" },
      dedupeKey: "queued",
    });
    throwing.add("reply:b:1");
    const { posted, failed } = await pass({
      unansweredTurns: answersOf([turn("a"), turn("b"), turn("c")]),
    });
    expect(failed).toBeNull();
    expect(posted).toEqual(["queued", "reply:a:1", "reply:c:1"]);
    expect(rows.has("reply:b:1")).toBe(false);
  });

  test("goes once it no longer throws", async () => {
    const due = { unansweredTurns: answersOf([turn("a")]) };
    throwing.add("reply:a:1");
    await pass(due);
    throwing.clear();
    now += 29 * SECOND;
    expect((await pass(due)).posted).toEqual([]);
    now += SECOND;
    expect((await pass(due)).posted).toEqual(["reply:a:1"]);
    expect(errors.held.size).toBe(0);
  });

  test("is tried again for an hour, then ends without its words, its thread told once", async () => {
    throwing.add("reply:a:1");
    const due = { unansweredTurns: answersOf([turn("a")]) };
    const at = await untilGivenUp("reply:a:1", due);
    // As a queued row that throws: 30 s, twice that each time, 5 min at most.
    expect(at.slice(0, 7).map((ms) => ms / SECOND)).toEqual([
      0, 30, 90, 210, 450, 750, 1050,
    ]);
    expect(at.at(-1)).toBeGreaterThanOrEqual(HOUR);
    expect(at.at(-2)).toBeLessThan(HOUR);
    expect(rows.get("reply:a:1")).toMatchObject({
      givenUp: true,
      kind: "reply",
      body: { text: "" },
    });
    const told = rows.get("uncertain:reply:a:1");
    expect(told).toMatchObject({
      kind: "failure_notice",
      threadTs: turn("a").threadTs,
      sessionLinkId: "a",
      body: { text: SLACK_OUTBOX_MESSAGES.en.uncertain },
    });
    expect(rows.size).toBe(2);
    expect(errors.held.size).toBe(0);
    tries = [];
    await pass(due);
    expect(tries).toEqual([]);
  });

  test("holds the later posts of its thread, whatever step finds them", async () => {
    throwing.add("reply:a:1");
    const asked = "needs_person:a:needs_input:1:1";
    const later = {
      ...place("a"),
      report: "needs_input" as const,
      turnId: 1,
      round: 1,
      requesterSlackUserId: null,
    };
    const due = {
      unansweredTurns: answersOf([turn("a", 1), turn("a", 2), turn("b")]),
      workReportsDue: async () => (rows.has(asked) ? [] : [later]),
    };
    // Found before the answer threw, so ahead of it.
    expect((await pass(due)).posted).toEqual([asked, "reply:b:1"]);
    rows.delete(asked);
    sent.delete(asked);
    now += 10 * SECOND;
    expect((await pass(due)).posted).toEqual([]);
    throwing.clear();
    now += 20 * SECOND;
    expect((await pass(due)).posted).toEqual(["reply:a:1", "reply:a:2"]);
    expect((await pass(due)).posted).toEqual([asked]);
  });

  test("is sent before what another flow queued in its thread after it threw", async () => {
    const due = { unansweredTurns: answersOf([turn("a")]) };
    queueDirectly("before", "a");
    // Another pass's claim, not lapsed yet.
    leasedUntil.set("before", 10 * SECOND);
    throwing.add("reply:a:1");
    now += SECOND;
    expect((await pass(due)).posted).toEqual([]);
    now += 9 * SECOND;
    queueDirectly("after", "a");
    queueDirectly("elsewhere", "b");
    now += SECOND;
    expect((await pass(due)).posted).toEqual(["before", "elsewhere"]);
    throwing.clear();
    // Its claim has lapsed, so one claim takes both, the later post first.
    now += 40 * SECOND;
    expect((await pass(due)).posted).toEqual(["reply:a:1"]);
    now += 30 * SECOND;
    expect((await pass(due)).posted).toEqual(["after"]);
  });

  test("holds what another flow queued for an hour at most", async () => {
    const due = { unansweredTurns: answersOf([turn("a")]) };
    throwing.add("reply:a:1");
    await pass(due);
    now += SECOND;
    queueDirectly("after", "a");
    now = HOUR - SECOND;
    expect((await pass(due)).posted).toEqual([]);
    now += 30 * SECOND;
    expect((await pass(due)).posted).toEqual(["after"]);
    expect(errors.held.size).toBe(1);
  });

  test("holds nothing as a progress update, which yet waits behind another", async () => {
    const update = {
      ...place("a"),
      state: "running:1",
      updates: 0,
      startedAt: null,
      note: null,
      sources: null,
      sourcesTurn: null,
      personName: null,
      since: null,
      movable: false,
    };
    const KEY = "progress:a:1:running:1";
    throwing.add(KEY).add("reply:a:1");
    const due = {
      progressDue: async () => (rows.has(KEY) ? [] : [update]),
      unansweredTurns: answersOf([turn("a")]),
    };
    await pass(due);
    expect(tries).toEqual([KEY, "reply:a:1"]);
    throwing.clear();
    now += 30 * SECOND;
    expect((await pass(due)).posted).toEqual(["reply:a:1"]);
    expect((await pass(due)).posted).toEqual([KEY]);
  });

  test("holds no post of its thread once it is no longer due", async () => {
    throwing.add("reply:a:1");
    const turns = [turn("a", 1), turn("a", 2)];
    await pass({ unansweredTurns: answersOf(turns) });
    const left = { unansweredTurns: answersOf(turns.slice(1)) };
    await pass(left);
    expect((await pass(left)).posted).toEqual(["reply:a:2"]);
  });

  test("does not keep those behind a full batch of such posts from going", async () => {
    throwing.add("reply:a:1").add("reply:b:1");
    const due = {
      unansweredTurns: answersOf([turn("a"), turn("b"), turn("c"), turn("d")]),
    };
    expect((await pass(due, { batchSize: 2 })).posted).toEqual([]);
    expect((await pass(due, { batchSize: 2 })).posted).toEqual([
      "reply:c:1",
      "reply:d:1",
    ]);
  });

  test("as an answer given after its turn, holds those of its own thread alone", async () => {
    const said = [["a", 7] as const, ["a", 8] as const, ["b", 9] as const].map(
      ([link, resultSequence]) => ({
        ...turn(link),
        resultSequence,
        resultId: String(resultSequence),
        telling: "ended" as const,
        said: [turn(link).events],
      }),
    );
    const due: Partial<SurfaceOutboxDue> = {
      afterTurnReplies: async (limit, after) =>
        said
          .filter(
            (reply) =>
              Number(reply.resultId) > Number(after ?? 0) &&
              !rows.has(
                `after_turn:${reply.sessionLinkId}:1:${reply.resultSequence}`,
              ),
          )
          .slice(0, limit),
    };
    throwing.add("after_turn:a:1:7");
    expect(await pass(due)).toEqual({
      posted: ["after_turn:b:1:9"],
      failed: null,
    });
    throwing.clear();
    now += 30 * SECOND;
    expect((await pass(due)).posted).toEqual([
      "after_turn:a:1:7",
      "after_turn:a:1:8",
    ]);
  });

  test("is not counted when the error is every post's: the pass ends on it", async () => {
    throwing.add("reply:a:1");
    const due = { unansweredTurns: answersOf([turn("a"), turn("b")]) };
    const down = { storeDown: (thrown: unknown) => thrown === error };
    expect((await pass(due, down)).failed).toBe(error);
    expect(errors.held.size).toBe(0);
    expect(tries).toEqual(["reply:a:1"]);
    // Nor does it change what was timed before it.
    await pass(due);
    const before = structuredClone(errors.held.get("reply:a:1"));
    now += 40 * SECOND;
    expect((await pass(due, down)).failed).toBe(error);
    expect(errors.held.get("reply:a:1")).toEqual(before);
  });

  test("is logged by its kind of error and its key, never by its words", async () => {
    error = Object.assign(new Error(`params: ${WORDS}`), {
      cause: Object.assign(new Error(`Key (body)=(${WORDS})`), {
        code: "23514",
        constraint: "slack_outbox_user_check",
      }),
    });
    throwing.add("reply:a:1");
    await untilGivenUp("reply:a:1", {
      unansweredTurns: answersOf([turn("a")]),
    });
    const log = logged.join("\n");
    expect(log).toContain('"key":"reply:a:1"');
    expect(log).toContain('"error":"23514"');
    expect(log).not.toContain(WORDS);
  });
});

test("a step that cannot be read keeps no other from its posts", async () => {
  const { posted, failed } = await pass({
    unansweredTurns: answersOf([turn("a")]),
    unpostedInstructions: async () => {
      throw error;
    },
  });
  expect(failed).toBeNull();
  expect(posted).toEqual(["reply:a:1"]);
  expect(logged.join("\n")).toContain('"step":"instructions"');
  expect(logged.join("\n")).not.toContain(WORDS);
});

describe("the line beside an answer", () => {
  const skipped = turn("a", 1, {
    requesterSlackUserId: "U0ASKER",
    workspaceToolsSkipped: "requester",
  });
  const NOTE = "workspace_tools:a:1";

  test("is tried again after its answer went", async () => {
    throwing.add(NOTE);
    const due = { unansweredTurns: answersOf([skipped]) };
    expect((await pass(due)).posted).toEqual(["reply:a:1"]);
    throwing.clear();
    now += 30 * SECOND;
    expect((await pass(due)).posted).toEqual([NOTE]);
    expect(errors.notes.size).toBe(0);
  });

  test("is given up on after an hour, and is kept no longer", async () => {
    throwing.add(NOTE);
    await untilGivenUp(NOTE, { unansweredTurns: answersOf([skipped]) });
    expect(rows.get(NOTE)).toMatchObject({
      givenUp: true,
      surfaceUserId: "U0ASKER",
      body: { text: "" },
    });
    expect([errors.notes.size, errors.held.size]).toEqual([0, 0]);
  });
});

describe("a post of every step", () => {
  // Of no session: a web input's, and what a channel is told at its top.
  const { sessionId: _, sessionLinkId: __, ...unlinked } = place("a");
  const { threadTs: ___, ...channel } = unlinked;
  const inputId = crypto.randomUUID() as ConversationInputId;
  const dropped: string[] = [];
  const once =
    <T>(key: string, item: T) =>
    async () =>
      rows.has(key) ? [] : [item];
  const step = <K extends keyof SurfaceOutboxDue>(
    name: K,
    key: string,
    item: object,
    more: Partial<SurfaceOutboxDue> = {},
  ) =>
    [
      name,
      key,
      { [name]: once(key, item), ...more } as Partial<SurfaceOutboxDue>,
    ] as const;

  test.each([
    step("unpostedInstructions", "instruction:a:1", {
      ...place("a"),
      turnId: 1,
      sources: null,
      channel: "web",
      message: WORDS,
      senderName: "Ada",
      senderSlackUserId: null,
    }),
    step(
      "unmirroredInputs",
      `input_mirror:${inputId}`,
      {
        ...unlinked,
        inputId,
        body: WORDS,
        senderName: "Ada",
        senderSlackUserId: null,
        place: "known",
      },
      { dropInputMirror: async (id) => dropped.push(id) > 0 },
    ),
    step("lateStarts", "start_late:a:1", {
      ...place("a"),
      lineKey: "start_late:a:1",
    }),
    step("progressDue", "progress:a:1:running:1", {
      ...place("a"),
      state: "running:1",
      updates: 0,
      startedAt: null,
      note: null,
      sources: null,
      sourcesTurn: null,
      personName: null,
      since: null,
      movable: false,
    }),
    step("workReportsDue", "needs_person:a:needs_input:1:1", {
      ...place("a"),
      report: "needs_input",
      turnId: 1,
      round: 1,
      requesterSlackUserId: null,
    }),
    step("unansweredTurns", "failure:a:1", turn("a", 1, { state: "failed" })),
    step("afterTurnReplies", "after_turn:a:1:7", {
      ...turn("a"),
      resultSequence: 7,
      resultId: "7",
      telling: "ended",
      said: [turn("a").events],
    }),
    step("unpromptedRequests", "prompt:a:request-1", {
      ...place("a"),
      sources: null,
      sourcesTurn: null,
      requesterSlackUserId: null,
      prompt: {
        kind: "permission",
        requestId: "request-1",
        tool: "Bash",
        input: { command: "ls" },
        context: {},
        expiresAt: "2026-12-25T00:00:00.000Z",
      },
    }),
    step("unnoticedChannels", "channel-notice:agent-1:T0TEAM:C0ROOM:1", {
      ...channel,
      teamId: "T0TEAM",
      noticeVersion: 1,
      attempt: 0,
    }),
    step("untoldBudgetAlerts", "budget-alert:account-1:100", {
      ...channel,
      accountId: "account-1",
      line: 100,
      short: false,
    }),
  ])(
    "ends in the place and under the key it would go: %s",
    async (_name, key, due) => {
      // As it goes when nothing throws.
      await pass(due);
      const whole = rows.get(key);
      if (whole === undefined) throw new Error(`${key} was not put in`);
      rows.clear();
      sent.clear();
      throwing.add(key);
      await untilGivenUp(key, due);
      const { sources, sourcesTurn, correlationId, body, ...at } = whole;
      expect(rows.get(key)).toEqual({
        ...at,
        body: { text: "" },
        givenUp: true,
      });
    },
  );

  test("a web input given up on stays on the web", () => {
    expect(dropped).toEqual([inputId]);
  });
});
