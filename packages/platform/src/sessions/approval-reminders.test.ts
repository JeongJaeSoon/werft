import { describe, expect, test } from "bun:test";
import { parseUserId } from "@werft-ai/contracts";
import {
  type ApproverCandidate,
  approversOf,
} from "../access-control/approvers.ts";
import type { AnswerMembership } from "../surface/ports/channel-member-checkable.ts";
import {
  APPROVAL_REMINDER_EVERY_MS,
  APPROVAL_REMINDER_FIRST_MS,
  APPROVAL_REMINDER_LAST_MS,
  type ApprovalReminderStage,
  approvalCallDmKey,
  approvalCallReach,
  approvalKeptToChannels,
  approvalThreadSays,
  approvalWaitDedupeKey,
  reminderRecipients,
  reminderStage,
  remindersDue,
} from "./approval-reminders.ts";
import type {
  ApprovalPlace,
  RequestPlace,
} from "./ports/session-share-store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REGISTERED = Date.parse("2026-12-01T09:00:00Z");
const PARKED = REGISTERED + 5 * MINUTE;
const EXPIRES = REGISTERED + 7 * DAY;

const at = (ms: number, waiting = true, expires = EXPIRES) =>
  reminderStage({
    parkedAt: new Date(PARKED),
    expiresAt: new Date(expires),
    now: new Date(ms),
    waiting,
  });

// The order the stages come in; "last" closes it, and none comes back.
const rank = (stage: ApprovalReminderStage): number =>
  stage === "parked"
    ? 0
    : stage === "first"
      ? 1
      : stage === "last"
        ? Number.MAX_SAFE_INTEGER
        : 1 + Number(stage.slice("day_".length));

describe("reminderStage, every case", () => {
  test("at each boundary the wait is at one stage, the next one starting on it", () => {
    const cases: [number, ApprovalReminderStage | null][] = [
      [PARKED, "parked"],
      [PARKED + APPROVAL_REMINDER_FIRST_MS - 1, "parked"],
      [PARKED + APPROVAL_REMINDER_FIRST_MS, "first"],
      [
        PARKED + APPROVAL_REMINDER_FIRST_MS + APPROVAL_REMINDER_EVERY_MS - 1,
        "first",
      ],
      [
        PARKED + APPROVAL_REMINDER_FIRST_MS + APPROVAL_REMINDER_EVERY_MS,
        "day_1",
      ],
      [
        PARKED + APPROVAL_REMINDER_FIRST_MS + 2 * APPROVAL_REMINDER_EVERY_MS,
        "day_2",
      ],
      [EXPIRES - APPROVAL_REMINDER_LAST_MS - 1, "day_5"],
      [EXPIRES - APPROVAL_REMINDER_LAST_MS, "last"],
      [EXPIRES - 1, "last"],
      [EXPIRES, null],
      [EXPIRES + DAY, null],
    ];
    expect(cases.map(([ms]) => at(ms))).toEqual(
      cases.map(([, stage]) => stage),
    );
  });

  test("over the whole wait, minute by minute, stages only move on and each comes in order", () => {
    let previous = -1;
    const seen: ApprovalReminderStage[] = [];
    for (let ms = PARKED; ms < EXPIRES; ms += MINUTE) {
      const stage = at(ms);
      if (stage === null) throw new Error(`no stage at ${ms - PARKED}`);
      expect(rank(stage)).toBeGreaterThanOrEqual(previous);
      if (rank(stage) !== previous) seen.push(stage);
      previous = rank(stage);
    }
    expect(seen).toEqual([
      "parked",
      "first",
      "day_1",
      "day_2",
      "day_3",
      "day_4",
      "day_5",
      "last",
    ]);
  });

  test("a group no longer waiting is at no stage, whenever it is asked", () => {
    for (let ms = PARKED - HOUR; ms <= EXPIRES + HOUR; ms += 15 * MINUTE) {
      expect(at(ms, false)).toBeNull();
    }
  });

  test("a parked lifetime under a day is at its last stage from the park", () => {
    const short = PARKED + 2 * HOUR;
    expect(at(PARKED, true, short)).toBe("last");
    expect(at(short, true, short)).toBeNull();
  });
});

describe("remindersDue", () => {
  test("a late pass sends the stage it finds, not the ones it missed, and the park's line if it never went", () => {
    const late = (ms: number) =>
      remindersDue({
        parkedAt: new Date(PARKED),
        expiresAt: new Date(EXPIRES),
        now: new Date(ms),
        waiting: true,
      });
    expect(late(PARKED)).toEqual(["parked"]);
    expect(late(PARKED + 3 * DAY)).toEqual(["parked", "day_2"]);
    expect(late(EXPIRES - HOUR)).toEqual(["parked", "last"]);
    expect(late(EXPIRES)).toEqual([]);
    expect(
      remindersDue({
        parkedAt: new Date(PARKED),
        expiresAt: new Date(EXPIRES),
        now: new Date(PARKED + DAY),
        waiting: false,
      }),
    ).toEqual([]);
  });
});

const REQUESTER = "019a0000-0000-7000-8000-0000000000c1";
const ADMIN = "019a0000-0000-7000-8000-0000000000c3";
const MANAGER = "019a0000-0000-7000-8000-0000000000c2";
const ADMIN_REQUESTER = "019a0000-0000-7000-8000-0000000000c5";

const person = (
  userId: string,
  agentAdmin: boolean,
  role: ApproverCandidate["role"] = "member",
): ApproverCandidate => ({
  userId,
  role,
  agentRelation: agentAdmin ? "manager" : null,
});

describe("reminderRecipients, every place and stage", () => {
  const approvers = [
    person(REQUESTER, false),
    person(ADMIN, true),
    person(MANAGER, false, "owner"),
  ];
  const told = (place: ApprovalPlace, stage: ApprovalReminderStage) =>
    reminderRecipients(stage, { place, requesterUserId: REQUESTER, approvers })
      .map((recipient) => `${recipient.as}:${recipient.userId}`)
      .sort();
  const r = `requester:${REQUESTER}`;
  const a = `agent_admin:${ADMIN}`;
  const places: ApprovalPlace[] = [
    "public_channel",
    "private_channel",
    "dm",
    "private_session",
    "console",
    "api",
    "scheduled",
  ];
  const stages: ApprovalReminderStage[] = ["parked", "first", "day_3", "last"];

  test("the park tells the requester, the first reminder the agent's managers, later ones both; a workspace owner who is neither none", () => {
    const table = Object.fromEntries(
      places.map((place) => [
        place,
        Object.fromEntries(stages.map((stage) => [stage, told(place, stage)])),
      ]),
    );
    const both = [a, r].sort();
    expect(table).toEqual({
      public_channel: { parked: [r], first: [a], day_3: both, last: both },
      private_channel: { parked: [r], first: [a], day_3: both, last: both },
      // One person's own: nobody else, though the list holds an owner.
      dm: { parked: [r], first: [r], day_3: [r], last: [r] },
      private_session: { parked: [r], first: [r], day_3: [r], last: [r] },
      console: { parked: [r], first: [a], day_3: both, last: both },
      api: { parked: [r], first: [a], day_3: both, last: both },
      // A scheduled run names no requester: its owners take that part.
      scheduled: { parked: [a], first: [a], day_3: both, last: both },
    });
  });

  test("with no requester to tell, the park goes to the agent's managers, and in one person's own work to nobody", () => {
    const without = (place: ApprovalPlace) =>
      reminderRecipients("parked", {
        place,
        requesterUserId: null,
        approvers: [person(ADMIN, true)],
      }).map(({ as }) => as);
    expect(without("public_channel")).toEqual(["agent_admin"]);
    expect(without("console")).toEqual(["agent_admin"]);
    expect(without("dm")).toEqual([]);
    expect(without("private_session")).toEqual([]);
  });

  test("a requester who is also the agent's manager is told once, as the requester", () => {
    expect(
      reminderRecipients("day_1", {
        place: "console",
        requesterUserId: ADMIN_REQUESTER.toUpperCase(),
        approvers: [person(ADMIN_REQUESTER, true), person(ADMIN, true)],
      }),
    ).toEqual([
      { userId: parseUserId(ADMIN_REQUESTER), as: "requester" },
      { userId: parseUserId(ADMIN), as: "agent_admin" },
    ]);
  });

  test("no one who may answer: no one is told", () => {
    for (const stage of stages) {
      expect(
        reminderRecipients(stage, {
          place: "console",
          requesterUserId: REQUESTER,
          approvers: [],
        }),
      ).toEqual([]);
    }
  });
});

describe("approversOf", () => {
  const candidates = [
    person(REQUESTER, false),
    person(ADMIN, true),
    person(MANAGER, false, "owner"),
    person("019a0000-0000-7000-8000-0000000000c9", false),
  ];
  const privateAt: RequestPlace = {
    workspaceId: "019a0000-0000-7000-8000-0000000000a1",
    agentId: "019a0000-0000-7000-8000-00000000a0a1",
    place: "private_channel",
    requesterUserId: REQUESTER,
    channels: [
      {
        conversationId: "019a0000-0000-7000-8000-0000000000d1",
        agentId: "019a0000-0000-7000-8000-00000000a0a1",
        channelId: "C0PRIV",
      },
    ],
  };
  const members = (answers: Record<string, AnswerMembership>) => ({
    answerMembership: async (question: { userId: string }) =>
      answers[question.userId] ?? "not_member",
  });

  test("only the people the table names who are surely in the channel: unconfirmed is out", async () => {
    const may = await approversOf(
      privateAt,
      candidates,
      members({
        [REQUESTER]: "member",
        [ADMIN]: "unconfirmed",
        [MANAGER]: "member",
      }),
      async () => false,
    );
    expect(may.map((p) => p.userId)).toEqual([REQUESTER, MANAGER]);
  });

  test("outside a private channel the table alone decides", async () => {
    const may = await approversOf(
      { ...privateAt, place: "console", channels: [] },
      candidates,
      undefined,
      async () => false,
    );
    expect(may.map((p) => p.userId)).toEqual([REQUESTER, ADMIN, MANAGER]);
  });
});

describe("where a stage is told", () => {
  const requester = { as: "requester" as const };
  const admin = { as: "agent_admin" as const };

  test("the thread calls people by name, but for its one person and a requester its card already mentioned", () => {
    expect(approvalThreadSays("public_channel", "parked", [requester])).toBe(
      "line",
    );
    expect(approvalThreadSays("scheduled", "parked", [admin])).toBe("call");
    expect(approvalThreadSays("private_channel", "first", [admin])).toBe(
      "call",
    );
    expect(
      approvalThreadSays("public_channel", "day_1", [requester, admin]),
    ).toBe("call");
    expect(approvalThreadSays("dm", "day_1", [requester])).toBe("line");
    expect(approvalThreadSays("private_session", "last", [requester])).toBe(
      "line",
    );
  });

  test("someone surely outside the channel gets a DM, or an invitation where the channel is private; anyone else a mention", () => {
    const reach = (closed: boolean) =>
      (["member", "unconfirmed", "not_member"] as const).map((membership) =>
        approvalCallReach(membership, closed),
      );
    expect(reach(false)).toEqual(["mention", "mention", "dm"]);
    expect(reach(true)).toEqual(["mention", "mention", "invite"]);
  });

  test("a session in any private channel is kept to its people, whatever place its turn was asked at, but for one person's own", () => {
    const channel = [{}];
    expect(approvalKeptToChannels("private_channel", channel)).toBe(true);
    expect(approvalKeptToChannels("scheduled", channel)).toBe(true);
    expect(approvalKeptToChannels("scheduled", [])).toBe(false);
    expect(approvalKeptToChannels("private_session", channel)).toBe(false);
  });
});

describe("approvalWaitDedupeKey", () => {
  test("a line that calls several is keyed by its thread, and the DM it leaves someone as one written without a thread", () => {
    const sessionLinkId = "019a0000-0000-7000-8000-0000000000e1";
    const line = approvalWaitDedupeKey({
      turnRowId: 42,
      stage: "first",
      sessionLinkId,
    });
    expect(line).toBe(
      `approval_wait:42:first:${sessionLinkId}:${sessionLinkId}`,
    );
    expect(approvalCallDmKey(line, ADMIN)).toBe(
      approvalWaitDedupeKey({
        turnRowId: 42,
        stage: "first",
        userId: parseUserId(ADMIN),
      }),
    );
  });

  test("one key per group, stage and person, and per thread for a thread's line", () => {
    const userId = parseUserId(ADMIN);
    expect(
      approvalWaitDedupeKey({ turnRowId: 42, stage: "day_2", userId }),
    ).toBe(`approval_wait:42:day_2:${ADMIN}`);
    expect(
      approvalWaitDedupeKey({
        turnRowId: 42,
        stage: "parked",
        userId,
        sessionLinkId: "019a0000-0000-7000-8000-0000000000e1",
      }),
    ).toBe(
      `approval_wait:42:parked:${ADMIN}:019a0000-0000-7000-8000-0000000000e1`,
    );
  });
});
