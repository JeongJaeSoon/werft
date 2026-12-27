import { expect, test } from "bun:test";
import {
  asWerftNotice,
  SURFACE_OUTBOX_KIND_TABLE,
  SURFACE_OUTBOX_KIND_VALUES,
  SURFACE_OUTBOX_UNDER_STOP,
  type SurfaceOutboxKindTable,
  type SurfaceOutboxUnderStopTable,
  surfaceOutboxKindsSentBy,
  surfaceOutboxLook,
} from "./surface-outbox-store.ts";

test("the kind table sends a notice by Notifiable, a decision request by Approvable, and the rest directly", () => {
  expect(surfaceOutboxKindsSentBy("notify")).toEqual([
    "notice",
    "failure_notice",
    "action_notice",
    "model_notice",
    "approval_dm",
    "agent_admin_dm",
  ]);
  expect(surfaceOutboxKindsSentBy("decision")).toEqual(["input_notice"]);
  expect(surfaceOutboxKindsSentBy("direct")).toEqual([
    "instruction",
    "reply",
    "welcome",
    "input_mirror",
    "channel_notice",
    "progress",
    "reaction",
    "conversation_reply",
    "emergency_stop_notice",
    "task_proposal",
    "routine_notice",
    "routine_proposal",
    "channel_introduction",
    "publish_notice",
    "channel_scope_notice",
    "listen_change",
    "publish_dm",
    "look_around_post",
    "look_around_proposal",
    "budget_notice",
    "finish_dm",
    "thread_post",
    "handoff_line",
    "file_post",
  ]);
});

test("Werft's own lines look like notices; answers, cards, a person's words and the welcome do not", () => {
  expect(
    SURFACE_OUTBOX_KIND_VALUES.filter(
      (kind) => SURFACE_OUTBOX_KIND_TABLE[kind].look === "notice",
    ),
  ).toEqual([
    "notice",
    "failure_notice",
    "action_notice",
    "model_notice",
    "channel_notice",
    "emergency_stop_notice",
    "approval_dm",
    "routine_notice",
    "channel_scope_notice",
    "agent_admin_dm",
    "listen_change",
    "budget_notice",
    "finish_dm",
    "handoff_line",
  ]);
  // A single line of an answer kind is marked on its body.
  expect(
    surfaceOutboxLook({ kind: "conversation_reply", body: { look: "notice" } }),
  ).toBe("notice");
  expect(surfaceOutboxLook({ kind: "conversation_reply", body: {} })).toBe(
    "answer",
  );
  expect(asWerftNotice({ text: "x" })).toEqual({ text: "x", look: "notice" });
});

test("a kind row without its look does not compile", () => {
  const row = { send: "direct", aiLabelled: true } as const;
  const table = { ...SURFACE_OUTBOX_KIND_TABLE, reply: row };
  // @ts-expect-error every kind has to say how it looks
  const typed: SurfaceOutboxKindTable = table;
  expect(typed.reply.look).toBeUndefined();
});

test("under an emergency stop only a standing message is edited and only the stop's own line goes; every other kind ends", () => {
  const under = (what: string) =>
    SURFACE_OUTBOX_KIND_VALUES.filter(
      (kind) => SURFACE_OUTBOX_UNDER_STOP[kind] === what,
    );
  expect(under("edits")).toEqual(["progress", "handoff_line"]);
  expect(under("goes")).toEqual(["emergency_stop_notice"]);
  expect(under("ends")).toHaveLength(SURFACE_OUTBOX_KIND_VALUES.length - 3);
});

test("a kind without a word for an emergency stop does not compile", () => {
  const { reply: _, ...table } = SURFACE_OUTBOX_UNDER_STOP;
  // @ts-expect-error every kind has to say what a stop makes of it
  const typed: SurfaceOutboxUnderStopTable = table;
  expect(typed.reply).toBeUndefined();
});

test("a person's words, a reaction, a routine's line, a budget line, a post of files and a line of handed-on work carry no AI line; every other kind does", () => {
  expect(
    SURFACE_OUTBOX_KIND_VALUES.filter(
      (kind) => !SURFACE_OUTBOX_KIND_TABLE[kind].aiLabelled,
    ),
  ).toEqual([
    "instruction",
    "input_mirror",
    "reaction",
    "routine_notice",
    "agent_admin_dm",
    "listen_change",
    "budget_notice",
    "finish_dm",
    "handoff_line",
    "file_post",
  ]);
});
