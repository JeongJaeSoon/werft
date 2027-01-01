import { expect, test } from "bun:test";
import {
  asWerftNotice,
  type SurfaceOutboxEntry,
  type SurfaceOutboxSaid,
  surfaceOutboxFrom,
} from "./surface-outbox-said.ts";
import {
  SURFACE_OUTBOX_KIND_TABLE,
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxKindTable,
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
  expect(asWerftNotice({ text: "x", tells: "failed" })).toEqual({
    text: "x",
    tells: "failed",
    look: "notice",
  });
});

test("a row goes out as its kind's speaker, but a line marked a notice as Werft and the agent's own question as the agent", () => {
  const from = (who: string) =>
    SURFACE_OUTBOX_KIND_VALUES.filter(
      (kind) =>
        SURFACE_OUTBOX_KIND_TABLE[kind].look === "answer" &&
        surfaceOutboxFrom({ kind, body: {} }) === who,
    );
  expect(from("person")).toEqual(["instruction", "input_mirror"]);
  expect(from("werft")).toEqual([
    "input_notice",
    "publish_notice",
    "publish_dm",
  ]);
  for (const kind of SURFACE_OUTBOX_KIND_VALUES) {
    if (SURFACE_OUTBOX_KIND_TABLE[kind].look === "notice")
      expect(surfaceOutboxFrom({ kind, body: {} })).toBe("werft");
    expect(surfaceOutboxFrom({ kind, body: { look: "notice" } })).toBe("werft");
  }
  expect(
    surfaceOutboxFrom({ kind: "input_notice", body: { from: "agent" } }),
  ).toBe("agent");
});

test("a line of Werft's that names no notice does not compile, nor an agent's that names one", () => {
  // @ts-expect-error Werft's line has to say which notice it is
  const unnamed: SurfaceOutboxSaid = { kind: "notice", body: { text: "x" } };
  const marked: SurfaceOutboxSaid = {
    kind: "reply",
    // @ts-expect-error so does one marked in an answer's kind
    body: { text: "x", look: "notice" },
  };
  // @ts-expect-error the agent's own words are no notice
  const agents: SurfaceOutboxSaid = {
    kind: "reply",
    body: { text: "x", tells: "failed" },
  };
  expect([unnamed, marked, agents]).toHaveLength(3);
  // @ts-expect-error a row to write is held to the same
  const row: SurfaceOutboxEntry = {
    kind: "notice",
    body: { text: "x" },
    workspaceId: "w",
    agentId: "a",
    appId: "app",
    installationId: "i",
    channelId: "C",
    threadTs: "1.0",
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    dedupeKey: "k",
  };
  expect(row.dedupeKey).toBe("k");
});

test("a kind row without its look does not compile", () => {
  const row = { send: "direct", aiLabelled: true, underStop: "ends" } as const;
  const table = { ...SURFACE_OUTBOX_KIND_TABLE, reply: row };
  // @ts-expect-error every kind has to say how it looks
  const typed: SurfaceOutboxKindTable = table;
  expect(typed.reply.look).toBeUndefined();
});

test("under an emergency stop only a standing message is edited and only the stop's own line goes; every other kind ends", () => {
  const under = (what: string) =>
    SURFACE_OUTBOX_KIND_VALUES.filter(
      (kind) => SURFACE_OUTBOX_KIND_TABLE[kind].underStop === what,
    );
  expect(under("edits")).toEqual(["progress", "handoff_line"]);
  expect(under("goes")).toEqual(["emergency_stop_notice"]);
  expect(under("ends")).toHaveLength(SURFACE_OUTBOX_KIND_VALUES.length - 3);
});

test("a kind without a word for an emergency stop does not compile", () => {
  const row = {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
  } as const;
  const table = { ...SURFACE_OUTBOX_KIND_TABLE, reply: row };
  // @ts-expect-error every kind has to say what a stop makes of it
  const typed: SurfaceOutboxKindTable = table;
  expect(typed.reply.underStop).toBeUndefined();
});

test("a kind no feature's file has does not compile, and no file has one the list lacks", () => {
  const { reply: _, ...table } = SURFACE_OUTBOX_KIND_TABLE;
  // @ts-expect-error every kind of the list has its row
  const typed: SurfaceOutboxKindTable = table;
  expect(typed.reply).toBeUndefined();
  expect(Object.keys(SURFACE_OUTBOX_KIND_TABLE).sort()).toEqual(
    [...SURFACE_OUTBOX_KIND_VALUES].sort(),
  );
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
