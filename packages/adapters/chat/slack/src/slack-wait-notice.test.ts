import { describe, expect, test } from "bun:test";
import { USER_LOCALE_VALUES, type WaitId } from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import { enqueueSlackTurnAnswers } from "./slack-outbox-enqueue.ts";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";

const WAIT = "00000000-0000-4000-8000-000000000412" as WaitId;

describe("the line of a wait just armed", () => {
  test.each(USER_LOCALE_VALUES)(
    "is Werft's grey line over one [Turn off] that names the wait, in %s",
    (locale) => {
      const shown = slackOutboxPresentation({
        kind: "failure_notice",
        body: { text: "waiting for CI", locale, wait_id: WAIT },
      });
      const label = { ko: "끄기", ja: "オフにする", en: "Turn off" }[locale];
      expect(shown).toMatchObject({
        kind: "blocks",
        blocks: [
          { type: "context" },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                text: { text: label },
                action_id: "wait.turn_off",
                value: JSON.stringify({ w: WAIT }),
              },
            ],
          },
        ],
      });
    },
  );

  test("a line that names no wait has no button", () => {
    const shown = slackOutboxPresentation({
      kind: "failure_notice",
      body: { text: "the wait ended", locale: "en" },
    });
    expect(JSON.stringify(shown)).not.toContain("wait.turn_off");
  });
});

describe("the reply of a turn a wait woke", () => {
  async function textOf(over: Partial<SurfaceUnansweredTurn>) {
    const rows: SurfaceOutboxEntry[] = [];
    await enqueueSlackTurnAnswers({
      outbox: {
        unansweredTurns: async () => [
          {
            sessionLinkId: "link-1",
            sessionId: "00000000-0000-4000-8000-000000000001",
            workspaceId: "workspace-1",
            agentId: "agent-1",
            slackAppId: "app-1",
            installationId: "installation-1",
            channelId: "C0OPS",
            threadTs: "100.000100",
            locale: "en",
            turnId: 2,
            sources: null,
            state: "completed",
            requesterSlackUserId: "U0ASKER",
            events: [
              {
                type: "assistant",
                payload: { text: "The checks pass now." },
              },
            ],
            ...over,
          },
        ],
        enqueue: async (entry) => {
          rows.push(entry);
          return "enqueued" as const;
        },
      },
      consoleOrigin: null,
      limit: 10,
    });
    expect(rows).toHaveLength(1);
    return rows[0]?.body.text ?? "";
  }

  test("calls the person who asked at its head only as the wait's result", async () => {
    const step = await textOf({ endsWait: false });
    expect(step).not.toContain("<@");
    expect(await textOf({ endsWait: true })).toBe(`<@U0ASKER> ${step}`);
  });

  test("calls no one when it failed, or no Slack account is known", async () => {
    for (const over of [
      { state: "failed" as const },
      { requesterSlackUserId: null },
    ]) {
      expect(await textOf({ endsWait: true, ...over })).not.toContain("<@");
    }
  });
});
