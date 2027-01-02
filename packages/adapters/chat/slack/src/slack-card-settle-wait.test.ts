import { describe, expect, test } from "bun:test";
import type { WaitEndReason, WaitId } from "@werft-ai/contracts";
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
    heldForWords = false,
    canTurnOn = false,
    repliesOff = canTurnOn,
    rendered = null,
  }: {
    canTurnOn?: boolean;
    repliesOff?: boolean;
    stopped?: boolean;
    heldForWords?: boolean;
    rendered?: SurfaceCardClaim["rendered"];
  } = {},
) {
  const calls: unknown[][] = [];
  const batches = [[{ ...claimOf(), rendered }], []];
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
      canTurnOn,
      repliesOff,
      stopped,
      heldForWords,
      ...(heldForWords ? { dueAt: new Date("2026-10-09T03:00:00Z") } : {}),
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
      text: expect.stringContaining("긴급 정지로 PR #412 일을 멈췄어요."),
      rendered: "waitStopped",
      button: true,
    });
  });

  test("while one for a time goes with a person's next words the same post says so, over its [Turn off]", async () => {
    const calls = await settleWith(null, undefined, { heldForWords: true });
    expect(edited(calls)).toEqual({
      text: expect.stringMatching(
        /^<!date\^\d+\^.*> 리마인드는 멈춰 있어요\. 다시 말하면 그 말과 함께 전해요\.$/,
      ),
      rendered: "waitForWords",
      button: true,
    });
  });

  test.each(["waitStopped", "waitForWords"] as const)(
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

  test("once turned off, one that may be turned on again says so over its [Turn on], and goes when it may not", async () => {
    const calls = await settleWith("cancelled_by_person", undefined, {
      canTurnOn: true,
    });
    expect(edited(calls)).toEqual({
      text: "PR #412의 자동 응답이 꺼져 있습니다. 켜면 그때부터 오는 리뷰와 CI 실패에 이어서 일합니다.",
      rendered: "waitOff",
      button: false,
    });
    const [, edit] = calls[0] as [string, { blocks: unknown[] }];
    expect(JSON.stringify(edit.blocks)).toContain("wait.turn_on");
    expect(
      await settleWith("cancelled_by_person", undefined, {
        rendered: "waitOff",
      }),
    ).toEqual(GONE);
  });

  test("while a review someone asked for is waited for, the post says it is off and when it may be turned on, with no button", async () => {
    const calls = await settleWith("cancelled_by_person", undefined, {
      repliesOff: true,
      rendered: "waitOff",
    });
    expect(edited(calls)).toEqual({
      text: "PR #412의 자동 응답이 꺼져 있습니다. 부탁받은 일로 이 PR의 리뷰를 기다리고 있어서, 그 일이 끝나면 다시 켤 수 있습니다.",
      rendered: "waitOffHeld",
      button: false,
    });
    const [, edit] = calls[0] as [string, { blocks: unknown[] }];
    expect(JSON.stringify(edit.blocks)).not.toContain("wait.turn_on");
  });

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
