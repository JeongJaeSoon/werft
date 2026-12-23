import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import { enqueueSlackTurnAnswers } from "./slack-outbox-enqueue.ts";

const turn = (
  turnId: number,
  over: Partial<SurfaceUnansweredTurn>,
): SurfaceUnansweredTurn => ({
  sessionLinkId: "link-1",
  sessionId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0OPS",
  threadTs: "100.000100",
  locale: "ko",
  turnId,
  sources: null,
  state: "completed",
  requesterSlackUserId: "U0ASKER",
  events: [
    {
      type: "assistant",
      payload: { message: { content: [{ type: "text", text: "done" }] } },
    },
  ],
  ...over,
});

async function textsFor(turns: SurfaceUnansweredTurn[]) {
  const rows: SurfaceOutboxEntry[] = [];
  await enqueueSlackTurnAnswers({
    outbox: {
      unansweredTurns: async () => turns,
      enqueue: async (entry) => {
        rows.push(entry);
        return "enqueued" as const;
      },
    },
    consoleOrigin: "https://console.example",
    limit: 10,
  });
  return rows.map(({ kind, body }) => ({ kind, text: body.text }));
}

test("a turn whose workspace tools went unused for its place says why once, under its answer, in the thread's language", async () => {
  const [plain] = await textsFor([turn(1, {})]);
  const said = plain?.text ?? "";
  const [plainJa] = await textsFor([turn(1, { locale: "ja" })]);
  const saidJa = plainJa?.text ?? "";
  expect(
    await textsFor([
      turn(1, {}),
      turn(2, { workspaceToolsSkipped: "shared_channel" }),
      turn(3, { workspaceToolsSkipped: "requester", locale: "ja" }),
      turn(4, {
        state: "failed",
        workspaceToolsSkipped: "shared_channel",
        locale: "en",
        events: [],
      }),
      turn(5, { workspaceToolsSkipped: "unconfirmed" }),
    ]),
  ).toEqual([
    { kind: "reply", text: said },
    {
      kind: "reply",
      text: `${said}\n\n${SLACK_NOTICE_MESSAGES.ko.workspaceToolsSharedChannel}`,
    },
    {
      kind: "reply",
      text: `${saidJa}\n\n${SLACK_NOTICE_MESSAGES.ja.workspaceToolsRequester}`,
    },
    {
      kind: "failure_notice",
      text: `${SLACK_NOTICE_MESSAGES.en.failed}\n\n${SLACK_NOTICE_MESSAGES.en.workspaceToolsSharedChannel}`,
    },
    {
      kind: "reply",
      text: `${said}\n\n${SLACK_NOTICE_MESSAGES.ko.workspaceToolsUnconfirmed}`,
    },
  ]);
  expect(said).not.toBe("");
});

test("a line said to the person who asked alone carries no such line", async () => {
  expect(
    await textsFor([
      turn(1, {
        state: "failed",
        events: [],
        budgetRefusal: { owner: "user", first: false },
        budgetTellable: true,
        workspaceToolsSkipped: "shared_channel",
      }),
    ]),
  ).toEqual([
    { kind: "notice", text: SLACK_NOTICE_MESSAGES.ko.budgetAccountUser },
  ]);
});
