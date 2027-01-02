import { describe, expect, test } from "bun:test";
import {
  SLACK_CHANNEL_THREAD_TS,
  type WaitEndReason,
  type WaitId,
} from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import { SlackApiError } from "./slack-config-api.ts";

// The line telling a thread what its agent waits for, once the settle pass
// takes it up: what it says then, and that a failed edit is only tried again.

const claimOf = (): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: "slack-app-1",
  sessionId: crypto.randomUUID(),
  channelId: "C0ROOM1",
  messageTs: "1700000000.000300",
  dedupeKey: `wait-line:${crypto.randomUUID()}:armed:1`,
  body: {
    text: "waiting for CI",
    locale: "ko",
    wait_id: crypto.randomUUID() as WaitId,
  },
  kind: "failure_notice",
  surfaceUserId: null,
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  aiLabel: { requestedBy: "Ada Lovelace" },
});

/** One pass over the line, its wait ended for `endReason` (null: open). */
async function settleWith(
  endReason: WaitEndReason | null,
  edit: () => void = () => {},
  {
    stopped = false,
    paused = false,
    heldForWords = false,
    rendered = null,
    at = {},
  }: {
    stopped?: boolean;
    paused?: boolean;
    heldForWords?: boolean;
    rendered?: SurfaceCardClaim["rendered"];
    at?: { channelId?: string; threadTs?: string };
  } = {},
) {
  const calls: unknown[][] = [];
  const batches = [[{ ...claimOf(), rendered, ...at }], []];
  const told = (name: string) => async (_fence: unknown, input?: unknown) => {
    calls.push([name, input]);
    return true;
  };
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => batches.shift() ?? [],
    wait: async () => ({
      kind: "pr_checks",
      pullRequestNumber: 412,
      endReason,
      expiresAt: new Date("2026-10-10T03:00:00Z"),
      stopped,
      paused,
      heldForWords,
      ...(heldForWords || paused
        ? { dueAt: new Date("2026-10-09T03:00:00Z") }
        : {}),
    }),
    beginSend: async () => new Date(0),
    finish: told("finish"),
    skip: told("skip"),
    defer: told("defer"),
  } as unknown as SurfaceCardSettleStore;
  await settleSlackCards({
    store,
    slack: {
      updateMessage: async (_token: string, input: unknown) => {
        calls.push(["updateMessage", input]);
        edit();
      },
      removeMessage: async (_token: string, input: unknown) => {
        calls.push(["removeMessage", input]);
        edit();
      },
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return calls;
}

describe("the line of a wait in the card settle pass", () => {
  const GONE = [
    ["removeMessage", { channelId: "C0ROOM1", ts: "1700000000.000300" }],
    ["finish", expect.objectContaining({ rendered: "done" })],
  ];

  test.each(["done", "cancelled_by_person", "expired"] as const)(
    "once the wait ended as %s the post is taken down",
    async (endReason) => {
      expect(await settleWith(endReason)).toEqual(GONE);
    },
  );

  test("a post someone took down already is as good as taken down", async () => {
    expect(
      await settleWith("done", () => {
        throw new SlackApiError("chat.delete", "message_not_found", true);
      }),
    ).toEqual(GONE);
  });

  test("while the wait is open the post is left as it is", async () => {
    expect((await settleWith(null)).map(([name]) => name)).toEqual(["skip"]);
  });

  /** What the one edit wrote, and as what it was finished. */
  const edited = (calls: unknown[][]) => {
    expect(calls.map(([name]) => name)).toEqual(["updateMessage", "finish"]);
    const [[, edit], [, finish]] = calls as [
      [string, { text: string; blocks: unknown[] }],
      [string, { rendered: string }],
    ];
    return {
      text: edit.text,
      rendered: finish.rendered,
      button: JSON.stringify(edit.blocks).includes("wait.turn_off"),
    };
  };

  test("while an emergency stop holds the wait the same post says so, over its [Turn off]", async () => {
    const calls = await settleWith(null, undefined, { stopped: true });
    expect(edited(calls)).toEqual({
      text: expect.stringContaining("긴급 정지로 PR #412 일을 멈췄습니다."),
      rendered: "waitStopped",
      button: true,
    });
  });

  test.each([
    ["a channel's thread", {}, "이 스레드에서 저를 멘션하면 그 말과 함께"],
    ["a direct message", { channelId: "D1" }, "다시 말하면 그 말과 함께"],
    [
      "its own code channel",
      { threadTs: SLACK_CHANNEL_THREAD_TS },
      "다시 말하면 그 말과 함께",
    ],
  ])(
    "while one for a time goes with a person's next words the same post says how to say them in %s, over its [Turn off]",
    async (_where, at, how) => {
      const calls = await settleWith(null, undefined, {
        heldForWords: true,
        at,
      });
      expect(edited(calls)).toEqual({
        text: expect.stringMatching(
          new RegExp(
            `^<!date\\^\\d+\\^.*> 리마인드는 멈춰 있습니다\\.\\s${how}`,
          ),
        ),
        rendered: "waitForWords",
        button: true,
      });
    },
  );

  test("while its work is paused one for a time says to resume it, whatever else holds it", async () => {
    const calls = await settleWith(null, undefined, {
      paused: true,
      heldForWords: true,
    });
    expect(edited(calls)).toEqual({
      text: expect.stringMatching(
        /^작업이 일시 정지되어 <!date\^.*> 리마인드를 전할 수 없습니다\.\s그 전에 웹에서 작업을 다시 시작해 주세요\.$/,
      ),
      rendered: "waitPaused",
      button: true,
    });
  });

  test.each(["waitStopped", "waitPaused", "waitForWords"] as const)(
    "once the wait goes on after the stop the post says what it waits for again (%s)",
    async (rendered) => {
      const calls = await settleWith(null, undefined, { rendered });
      expect(edited(calls)).toEqual({
        text: "waiting for CI",
        rendered: "open",
        button: true,
      });
    },
  );

  test.each([
    ["an edit", null, { stopped: true }, "updateMessage"],
    ["a removal", "done", {}, "removeMessage"],
  ] as const)(
    "%s Slack refuses is owed again later",
    async (_what, endReason, wait, method) => {
      const calls = await settleWith(
        endReason,
        () => {
          throw new SlackApiError(method, "internal_error", true);
        },
        wait,
      );
      expect(calls.map(([name]) => name)).toEqual([method, "defer"]);
    },
  );
});
