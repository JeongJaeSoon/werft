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
  return rows.map(({ kind, body, surfaceUserId }) => ({
    kind,
    text: body.text,
    to: surfaceUserId,
  }));
}

const { ko, en, ja } = SLACK_NOTICE_MESSAGES;
const answer = async (locale: "ko" | "ja" = "ko") =>
  (await textsFor([turn(1, { locale })]))[0]?.text ?? "";

test("a turn whose workspace tools went unused for its place tells whoever asked for it why, alone and in the thread's language, and its answer says nothing of it", async () => {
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
      turn(6, { workspaceToolsSkipped: "earlier_requester" }),
      turn(7, { workspaceToolsSkipped: "earlier_requester", locale: "ja" }),
      turn(8, { workspaceToolsSkipped: "agent_turn" }),
    ]),
  ).toEqual([
    { kind: "reply", text: await answer(), to: null },
    { kind: "reply", text: await answer(), to: null },
    { kind: "notice", text: ko.workspaceToolsSharedChannel, to: "U0ASKER" },
    { kind: "reply", text: await answer("ja"), to: null },
    { kind: "notice", text: ja.workspaceToolsRequester, to: "U0ASKER" },
    { kind: "failure_notice", text: en.failed, to: null },
    { kind: "notice", text: en.workspaceToolsSharedChannel, to: "U0ASKER" },
    { kind: "reply", text: await answer(), to: null },
    { kind: "notice", text: ko.workspaceToolsUnconfirmed, to: "U0ASKER" },
    { kind: "reply", text: await answer(), to: null },
    {
      kind: "notice",
      text: "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요",
      to: "U0ASKER",
    },
    { kind: "reply", text: await answer("ja"), to: null },
    { kind: "notice", text: ja.workspaceToolsEarlierRequester, to: "U0ASKER" },
    { kind: "reply", text: await answer(), to: null },
    {
      kind: "notice",
      text: "이 작업에 게스트이거나 확인되지 않은 사람이 참여해, 에이전트가 스스로 이어 간 이번 일에서는 연결된 도구를 쓰지 않았어요. 구성원이 글을 쓰면 이어서 할 수 있어요",
      to: "U0ASKER",
    },
  ]);
});

test("a turn no one in Slack asked for says nothing of it in the channel, and one in a direct message says it under its answer", async () => {
  expect(
    await textsFor([
      turn(1, {
        requesterSlackUserId: null,
        workspaceToolsSkipped: "shared_channel",
      }),
      turn(2, { channelId: "D0ASKER", workspaceToolsSkipped: "requester" }),
    ]),
  ).toEqual([
    { kind: "reply", text: await answer(), to: null },
    {
      kind: "reply",
      text: `${await answer()}\n\n${ko.workspaceToolsRequester}`,
      to: null,
    },
  ]);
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
  ).toEqual([{ kind: "notice", text: ko.budgetAccountUser, to: "U0ASKER" }]);
});
