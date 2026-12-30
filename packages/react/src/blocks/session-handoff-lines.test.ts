import { describe, expect, test } from "bun:test";
import type {
  HandoffMessageView,
  HandoffView,
  TurnSummary,
} from "@werft-ai/contracts";
import type { ChatItem } from "./session-chat.tsx";
import {
  type ChatLine,
  isByAgent,
  lineStanding,
  standingOf,
  withHandoffs,
} from "./session-handoff-lines.ts";

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 24, 4, minute)).toISOString();

const message = (
  kind: HandoffMessageView["kind"],
  minute: number,
  text: string | null = kind,
): HandoffMessageView => ({
  id: `${kind}-${minute}`,
  kind,
  text,
  created_at: at(minute),
});

const handoff = (
  extra: Partial<Omit<HandoffView, "id">> & { id?: string } = {},
): HandoffView =>
  ({
    id: "h-1",
    state: "working",
    end_reason: null,
    readable: true,
    title: null,
    giver: {
      agent_id: "a-1",
      name: "배포 도우미",
      session_id: "s-1",
      session_title: null,
      turn_id: "1",
    },
    receiver: { agent_id: "a-2", name: "리뷰 도우미", session: null },
    created_at: at(1),
    ended_at: null,
    message_count: 1,
    messages: [message("request", 1)],
    ...extra,
  }) as HandoffView;

const user = (
  id: string,
  minute: number,
  requester: Partial<NonNullable<TurnSummary["requester"]>> = {},
): ChatItem =>
  ({
    kind: "user",
    id: `turn:${id}`,
    at: at(minute),
    turn: {
      turn_id: id,
      requester: { kind: "user", carried: false, ...requester },
    },
  }) as ChatItem;

const reply = (id: string, minute: number, text: string): ChatItem =>
  ({ kind: "reply", id, at: at(minute), text, error: false }) as ChatItem;

const ids = (lines: readonly ChatLine[]) => lines.map(({ id }) => id);

describe("isByAgent", () => {
  const turn = (requester: object | null) =>
    ({ requester }) as unknown as TurnSummary;

  test("another agent wrote it, unless the platform carried that turn on", () => {
    expect(isByAgent(turn({ by_agent: true, carried: false }))).toBe(true);
    expect(isByAgent(turn({ by_agent: true, carried: true }))).toBe(false);
    expect(isByAgent(turn({ carried: false }))).toBe(false);
    expect(isByAgent(turn(null))).toBe(false);
  });
});

describe("withHandoffs", () => {
  test("leaves the chat as it was with nothing read, or nothing handed", () => {
    const items = [user("1", 0), user("2", 5, { by_agent: true })];
    expect(withHandoffs(items, undefined)).toEqual(items);
    expect(withHandoffs(items, { received: null, given: [] })).toEqual(items);
  });

  test("draws no line for a turn whose words the reader is not given, whatever else is read", () => {
    const kept = user("1", 0);
    const withheld = {
      ...user("2", 5),
      turn: { message_withheld: true },
    } as ChatItem;
    for (const handoffs of [undefined, { received: null, given: [] }]) {
      expect(withHandoffs([kept, withheld], handoffs)).toEqual([kept]);
    }
    const given = [handoff({ created_at: at(1) })];
    expect(
      ids(withHandoffs([kept, withheld], { received: null, given })),
    ).toEqual(["turn:1", "handed:h-1"]);
  });

  test("draws one line for all a turn handed on, where it did, and drops the turn that brought it back", () => {
    const lines = withHandoffs(
      [
        user("1", 0),
        user("2", 9, { by_agent: true }),
        reply("r-1", 10, "다 됐어요"),
        user("3", 20),
      ],
      {
        received: null,
        given: [
          handoff({ id: "h-1" }),
          handoff({ id: "h-2", created_at: at(2) }),
          handoff({
            id: "h-3",
            created_at: at(21),
            giver: { ...handoff().giver, turn_id: "3" },
          }),
        ],
      },
    );
    expect(ids(lines)).toEqual([
      "turn:1",
      "handed:h-1",
      "r-1",
      "turn:3",
      "handed:h-3",
    ]);
    expect(
      lines.flatMap((line) =>
        line.kind === "handed" ? [ids2(line.handoffs)] : [],
      ),
    ).toEqual([["h-1", "h-2"], ["h-3"]]);
  });

  test("in the session that was handed work, says each message once", () => {
    const lines = withHandoffs(
      [
        user("1", 1, { by_agent: true }),
        reply("early", 2, "결과"),
        reply("asked", 3, "물어볼게요"),
        user("2", 4, { by_agent: true }),
        reply("last", 6, " 결과\n"),
      ],
      {
        received: handoff({
          messages: [
            message("request", 1),
            message("question", 3),
            message("answer", 4),
            message("result", 7, "결과"),
          ],
        }),
        given: [],
      },
    );
    // The reply a result repeats goes, and the same words said before stay.
    expect(ids(lines)).toEqual([
      "exchanged:request-1",
      "early",
      "asked",
      "exchanged:question-3",
      "exchanged:answer-4",
      "exchanged:result-7",
    ]);
  });

  test("keeps every reply when the result has no words", () => {
    const lines = withHandoffs([reply("r", 2, "")], {
      received: handoff({ messages: [message("result", 3, null)] }),
      given: [],
    });
    expect(ids(lines)).toEqual(["r", "exchanged:result-3"]);
  });
});

const ids2 = (handoffs: readonly HandoffView[]): string[] =>
  handoffs.map(({ id }) => id);

describe("standing", () => {
  const ended = (end_reason: HandoffView["end_reason"]) =>
    handoff({ state: "ended", end_reason, ended_at: at(9) });

  test("says how one ended", () => {
    expect(standingOf(handoff({ state: "asking" }))).toBe("asking");
    expect(standingOf(ended("done"))).toBe("done");
    expect(standingOf(ended("declined"))).toBe("declined");
    expect(standingOf(ended("no_budget"))).toBe("failed");
    for (const reason of [
      "stopped",
      "giver_stopped",
      "source_deleted",
    ] as const)
      expect(standingOf(ended(reason))).toBe("stopped");
  });

  test("a line waits while any goes on, and is held only when all that go on are", () => {
    const held = handoff({ state: "held" });
    expect(lineStanding([ended("done"), handoff()])).toBe("waiting");
    expect(lineStanding([held, handoff()])).toBe("waiting");
    expect(lineStanding([ended("done"), held])).toBe("held");
    const asks = handoff({ waits_for_person: true });
    expect(lineStanding([handoff(), held, asks])).toBe("approval");
  });

  test("an ended line says what came of it", () => {
    expect(lineStanding([ended("done"), ended("done")])).toBe("done");
    expect(lineStanding([ended("failed"), ended("done")])).toBe("partly");
    expect(lineStanding([ended("done"), ended("declined")])).toBe("partly");
    expect(lineStanding([ended("failed"), ended("stopped")])).toBe("failed");
    expect(lineStanding([ended("stopped"), ended("giver_stopped")])).toBe(
      "stopped",
    );
  });
});
