import { describe, expect, test } from "bun:test";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackBlockActionsPayload,
} from "@werft-ai/contracts";
import type { SurfaceCardClaim } from "@werft-ai/platform";
import {
  createListenPress,
  type ListenChanger,
  type ListenPressResult,
} from "./slack-listen-press.ts";
import { slackNoticeNow } from "./slack-notice-over.ts";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";
import { slackTaskProposalMessage } from "./slack-task-proposal.ts";

const APP = { workspaceId: "w", slackAppId: "sa", appId: "A1" };
const PROPOSAL = crypto.randomUUID();
const BINDING = crypto.randomUUID();

const payload = {
  team: { id: "T1" },
  user: { id: "U0PRESSER" },
  channel: { id: "C1" },
  message: { ts: "200.000001", thread_ts: "100.000001" },
} as unknown as SlackBlockActionsPayload;

function harness(
  result: ListenPressResult | "throws",
  opts: { left?: boolean; token?: string | null } = {},
) {
  const calls = {
    changed: [] as unknown[],
    told: [] as string[],
    settled: [] as string[],
    failed: 0,
    handled: [] as string[],
  };
  const changer: ListenChanger = {
    async change(input) {
      calls.changed.push(input);
      if (result === "throws") throw new Error("down");
      return result;
    },
  };
  const deferred: Promise<void>[] = [];
  const press = createListenPress({
    changer,
    ok: (r) => r as never,
    defer: (work) => {
      deferred.push(work());
    },
    botToken: async () => (opts.token === undefined ? "token" : opts.token),
    localeOf: async () => "en",
    channelLeftFor: async () => opts.left ?? false,
    tell: async (_p, said) => {
      calls.told.push(said.text);
    },
    settle: async (_p, ts) => {
      calls.settled.push(ts);
    },
    edit: async () => {
      throw new Error("a line is redrawn from its row");
    },
    failed: () => {
      calls.failed += 1;
    },
    handled: (_a, outcome) => {
      calls.handled.push(outcome as unknown as string);
    },
  });
  return { calls, press, settle: () => Promise.all(deferred) };
}

const mentionOnly = {
  action_id: SLACK_INTERACTION_ACTIONS.listenMentionOnly,
  value: JSON.stringify({ p: PROPOSAL }),
};
const undo = {
  action_id: SLACK_INTERACTION_ACTIONS.listenUndo,
  value: JSON.stringify({ b: BINDING }),
};

describe("the listen buttons' press", () => {
  test("the mention-only button asks the changer with the proposal id and the post's own ts, and a told refusal reaches only the presser", async () => {
    const h = harness({ kind: "told", message: "listenNoRight" });

    const outcome = await h.press("agent", APP, payload, mentionOnly);
    await h.settle();

    expect(outcome as unknown).toBe("accepted");
    expect(h.calls.changed).toMatchObject([
      {
        press: { kind: "mention_only", proposalId: PROPOSAL },
        channelId: "C1",
        messageTs: "200.000001",
        slackUserId: "U0PRESSER",
      },
    ]);
    expect(h.calls.told).toEqual([SLACK_NOTICE_MESSAGES.en.listenNoRight]);
    expect(h.calls.settled).toEqual([]);
  });

  test("a change tells no one on its own: the line in the thread is the answer", async () => {
    const h = harness({ kind: "changed" });

    await h.press("agent", APP, payload, mentionOnly);
    await h.settle();

    expect(h.calls.told).toEqual([]);
    expect(h.calls.settled).toEqual([]);
  });

  test("an undo asks the changer with the binding, and has the pressed line redrawn", async () => {
    const h = harness({ kind: "undone" });

    await h.press("agent", APP, payload, undo);
    await h.settle();

    expect(h.calls.changed).toMatchObject([
      { press: { kind: "undo", bindingId: BINDING } },
    ]);
    expect(h.calls.settled).toEqual(["200.000001"]);
    expect(h.calls.told).toEqual([]);
  });

  test.each([
    ["not JSON", "not json"],
    ["an id that is no uuid", JSON.stringify({ b: "x" })],
    ["extra keys", JSON.stringify({ b: BINDING, extra: 1 })],
  ])(
    "an undo value that is %s is ignored and asks nothing",
    async (_n, value) => {
      const h = harness({ kind: "changed" });

      const outcome = await h.press("agent", APP, payload, {
        action_id: SLACK_INTERACTION_ACTIONS.listenUndo,
        value,
      });
      await h.settle();

      expect(outcome as unknown).toBe("ignored");
      expect(h.calls.changed).toEqual([]);
    },
  );

  test("a channel the bot left is refused and nothing is asked", async () => {
    const h = harness({ kind: "changed" }, { left: true });

    const outcome = await h.press("agent", APP, payload, mentionOnly);
    await h.settle();

    expect(outcome as unknown).toBe("refused:channel_left");
    expect(h.calls.changed).toEqual([]);
  });

  test("with no bot token nothing is asked", async () => {
    const h = harness({ kind: "changed" }, { token: null });

    expect((await h.press("agent", APP, payload, undo)) as unknown).toBe(
      "refused:no_bot_token",
    );
    expect(h.calls.changed).toEqual([]);
  });

  test("a changer that throws is reported and the presser is told it is unavailable", async () => {
    const h = harness("throws");

    await h.press("agent", APP, payload, mentionOnly);
    await h.settle();

    expect(h.calls.failed).toBe(1);
    expect(h.calls.told).toEqual([SLACK_NOTICE_MESSAGES.en.listenUnavailable]);
  });
});

describe("the proposal post and the undone line", () => {
  test("a proposal carries [Start] and the mention-only button with the same proposal id", () => {
    const message = slackTaskProposalMessage({
      locale: "en",
      proposalId: PROPOSAL,
      text: "words",
    });

    const actions = message.blocks[1] as {
      elements: { text: { text: string }; action_id: string; value: string }[];
    };
    expect(actions.elements.map((e) => e.action_id)).toEqual([
      SLACK_INTERACTION_ACTIONS.proposalStart,
      SLACK_INTERACTION_ACTIONS.listenMentionOnly,
    ]);
    expect(actions.elements[1]?.text.text).toBe(
      SLACK_NOTICE_MESSAGES.en.listenMentionOnly,
    );
    expect(actions.elements.map((e) => e.value)).toEqual([
      JSON.stringify({ p: PROPOSAL }),
      JSON.stringify({ p: PROPOSAL }),
    ]);
  });

  test("the change line is drawn as Werft's grey line with one [Undo] carrying only the binding id", () => {
    const presentation = slackOutboxPresentation({
      kind: "listen_change",
      body: {
        text: "<@U0PRESSER> set this channel to mentions only",
        locale: "en",
        mention_user_ids: ["U0PRESSER"],
        binding_id: BINDING,
      },
    });

    expect(presentation.kind).toBe("blocks");
    const blocks = (presentation as { blocks: { type: string }[] }).blocks;
    expect(blocks.map((b) => b.type)).toEqual(["context", "actions"]);
    const [undoButton] = (
      blocks[1] as unknown as {
        elements: { action_id: string; value: string }[];
      }
    ).elements;
    expect(undoButton).toMatchObject({
      action_id: SLACK_INTERACTION_ACTIONS.listenUndo,
      value: JSON.stringify({ b: BINDING }),
    });
  });

  test.each([
    ["who undid it", "<@U0PRESSER> changed it back", "<@U0PRESSER>"],
    ["that it was changed since", undefined, "changed again since"],
  ])(
    "the line keeps its words once undone, says %s, and has no button left",
    async (_what, over, said) => {
      const shape = await slackNoticeNow(
        {
          kind: "listen_change",
          channelId: "C1",
          body: {
            tells: "listenChanged",
            text: "set to mentions only",
            locale: "en",
            mention_user_ids: ["U0PRESSER"],
            binding_id: BINDING,
            ...(over !== undefined && { over }),
          },
        } as unknown as SurfaceCardClaim,
        "listenChanged",
        { standing: "over" },
        0,
      );

      if (shape === "keep") throw new Error("the line was left as it was");
      const json = JSON.stringify(shape.blocks);
      expect(json).toContain("set to mentions only");
      expect(json).toContain(said);
      expect(json).not.toContain('"actions"');
      expect(shape.text).toContain("set to mentions only");
    },
  );
});
