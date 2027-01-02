import { describe, expect, test } from "bun:test";
import {
  type AssistantDraft,
  SEND_DRAFT_REQUEST_TOOL,
  SLACK_INTERACTION_ACTIONS,
} from "@werft-ai/contracts";
import { slackRequestCard } from "./slack-draft-card.ts";
import { slackInstructionSender } from "./slack-instruction-sender.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import { type SlackPrompt, slackSettledCard } from "./slack-prompts.ts";
import { THREAD_POST_CARD_TEXT_MAX } from "./slack-thread-post-card.ts";

// Pressing send sends that very text there, in its person's name. So the card
// that has the button shows all of it, the place and who reads it.

const SESSION = crypto.randomUUID();
const DRAFT = crypto.randomUUID();
const TEXT = "Please put the release off until Friday.\n\n- and tell design";
const draft: AssistantDraft = {
  to: "session",
  name: "릴리스 42",
  sender: "정서윤",
  readers: { channel: "릴리스", share: null },
  state: "open",
};
const { guard } = slackOutboxGuard({
  kind: "input_notice",
  channelId: "D0ME",
  conversationScope: null,
});

type Permission = Extract<SlackPrompt, { kind: "permission" }>;
const drawn = (over: Partial<Permission> = {}) => {
  const card = slackRequestCard(
    {
      kind: "permission",
      sessionId: SESSION,
      requestId: "toolu_1",
      tool: SEND_DRAFT_REQUEST_TOOL,
      input: { draft_id: DRAFT, message: TEXT },
      context: { draft },
      rememberOffer: [{ toolName: SEND_DRAFT_REQUEST_TOOL }],
      expiresAt: "2026-11-03T00:00:00Z",
      ...over,
    },
    { locale: "ko", requesterSlackUserId: "U0ME", guard },
  );
  const actions = (
    card.blocks as { type: string; elements?: { action_id?: string }[] }[]
  ).flatMap((block) =>
    block.type === "actions"
      ? (block.elements ?? []).map(({ action_id }) => action_id)
      : [],
  );
  return { card, text: JSON.stringify(card.blocks), actions };
};
const { permissionAllow: SEND, permissionDeny: DROP } =
  SLACK_INTERACTION_ACTIONS;

describe("[보안] the card of a text the assistant would send", () => {
  test("shows the place, the whole text and who reads it, and sends or drops it", () => {
    const { text, actions } = drawn();
    expect(text).toContain("이 글을 ‘릴리스 42’에 보낼까요?");
    expect(text).toContain("Please put the release off until Friday.");
    expect(text).toContain("and tell design");
    expect(text).toContain("정서윤 님 이름으로 올라가고");
    expect(text).toContain("#릴리스 사람이 모두 봅니다");
    // No allow for the session either, though the run offers one.
    expect(actions).toEqual([SEND, DROP]);
  });

  test("names no place its person may not see", () => {
    const { name: _, ...nameless } = draft;
    const { text } = drawn({
      context: { draft: { ...nameless, readers: "others" } },
    });
    expect(text).not.toContain("릴리스");
    expect(text).toContain("다른 사람도 봅니다");
  });

  const unsendable: Record<string, Partial<Permission>> = {
    "a text too long for it": {
      input: {
        draft_id: DRAFT,
        message: "long ".repeat(THREAD_POST_CARD_TEXT_MAX / 4),
      },
    },
    "a text with characters nobody sees": {
      input: { draft_id: DRAFT, message: `Hi${String.fromCodePoint(0x200b)}!` },
    },
    "more than the text": {
      input: { draft_id: DRAFT, message: TEXT, also: "this" },
    },
    "no draft there is": { context: {} },
    "a call auto mode refused": {
      classifier: { verdict: "blocked", reason: "Sends words outside" },
    },
  };
  for (const [what, over] of Object.entries(unsendable)) {
    test(`has no send button for ${what}`, () => {
      const { actions, text } = drawn(over);
      expect(actions).toEqual([DROP]);
      expect(text).toContain("웹");
    });
  }
});

describe("the card once it is settled", () => {
  const settled = (
    decision: "allow" | "deny",
    state: AssistantDraft["state"],
    to: AssistantDraft["to"] = "session",
  ) => {
    const card = slackSettledCard({
      sessionId: SESSION,
      requestId: "toolu_1",
      locale: "ko",
      linkUrl: null,
      deciderSlackUserId: "U0ME",
      decidedVia: "slack",
      display: {
        kind: "permission",
        state: "answered",
        decision,
        tool: SEND_DRAFT_REQUEST_TOOL,
        input: { draft_id: DRAFT, message: TEXT },
        context: { draft: { ...draft, to, state } },
        expiresAt: "2026-11-03T00:00:00Z",
      },
    } as unknown as Parameters<typeof slackSettledCard>[0]);
    return JSON.stringify(card?.blocks);
  };

  test("says where it went, or why it did not", () => {
    expect(settled("allow", "sent")).toContain("✅ 보냈습니다 · 릴리스 42");
    expect(settled("deny", "open")).toContain("🚫 보내지 않았습니다");
    expect(settled("allow", "changed")).toContain(
      "🚫 보내지 않았습니다. 그사이 내용이나 볼 사람이 바뀌었습니다.",
    );
    expect(settled("allow", "refused")).toContain(
      "🚫 보내지 않았습니다. 지금은 이 세션에 보낼 수 없습니다.",
    );
    expect(settled("allow", "refused", "agent")).toContain(
      "🚫 보내지 않았습니다. 지금은 이 에이전트에게 부탁할 수 없습니다.",
    );
    for (const text of [settled("allow", "sent"), settled("deny", "open")]) {
      expect(text).not.toContain("release off");
    }
  });
});

test("the thread it went to is told who sent it, and that their assistant did", () => {
  expect(slackInstructionSender("assistant", "정서윤", "ko")).toBe(
    "정서윤 (비서)",
  );
});
