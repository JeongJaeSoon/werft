import { expect, test } from "bun:test";
import {
  ownAccountsUnusedLines,
  SLACK_NOTICE_MESSAGES,
  slackPublicLineText,
} from "@werft-ai/contracts";
import {
  type SurfaceOutboxEntry,
  type SurfaceUnansweredTurn,
  WORKER_OWNERSHIP_LOST_REASON,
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

const under = async (
  locale: "ko" | "ja",
  ...lines: ("toolsUnused" | "githubUnused")[]
) =>
  [
    await answer(locale),
    ...lines.map((line) => slackPublicLineText(locale, line)),
  ].join("\n\n");

test("a turn whose workspace tools went unused says so to everyone under its answer, and why to whoever asked for it alone, in the thread's language", async () => {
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
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
    { kind: "notice", text: ko.workspaceToolsSharedChannel, to: "U0ASKER" },
    { kind: "reply", text: await under("ja", "toolsUnused"), to: null },
    { kind: "notice", text: ja.workspaceToolsRequester, to: "U0ASKER" },
    {
      kind: "failure_notice",
      text: `${en.failed}\n\nThe connected tools were not used`,
      to: null,
    },
    { kind: "notice", text: en.workspaceToolsSharedChannel, to: "U0ASKER" },
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
    { kind: "notice", text: ko.workspaceToolsUnconfirmed, to: "U0ASKER" },
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
    {
      kind: "notice",
      text: "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요",
      to: "U0ASKER",
    },
    { kind: "reply", text: await under("ja", "toolsUnused"), to: null },
    { kind: "notice", text: ja.workspaceToolsEarlierRequester, to: "U0ASKER" },
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
  ]);
});

test("a turn no one in Slack asked for tells no one why, and one in a direct message says it under its answer", async () => {
  expect(
    await textsFor([
      turn(1, {
        requesterSlackUserId: null,
        workspaceToolsSkipped: "shared_channel",
      }),
      turn(2, { channelId: "D0ASKER", workspaceToolsSkipped: "requester" }),
    ]),
  ).toEqual([
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
    {
      kind: "reply",
      text: `${await answer()}\n\n${ko.workspaceToolsRequester}`,
      to: null,
    },
  ]);
});

test("the GitHub tools' line goes where the connected tools' does, in each language, and both in one", async () => {
  expect([ko.githubRefused, en.githubRefused, ja.githubRefused]).toEqual([
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 GitHub 도구(PR, 이슈, 리뷰, CI, push, workflow)를 쓰지 않았어요. 워크스페이스 구성원이 이어서 요청하면 쓸 수 있어요",
    "A guest or someone who could not be confirmed took part in this work, so the GitHub tools (pull requests, issues, reviews, CI, pushes, workflows) were not used. They work when a workspace member asks next",
    "この作業にゲストまたは確認できない人が参加したため、GitHub のツール (PR、イシュー、レビュー、CI、push、workflow) は使いませんでした。ワークスペースのメンバーが続けて依頼すれば使えます",
  ]);
  const both = `${ko.workspaceToolsRequester}\n\n${ko.githubRefused}`;
  expect(
    await textsFor([
      turn(1, { githubRefused: true, locale: "ja" }),
      turn(2, { githubRefused: true, workspaceToolsSkipped: "requester" }),
      turn(3, { githubRefused: true, requesterSlackUserId: null }),
      turn(4, {
        githubRefused: true,
        workspaceToolsSkipped: "requester",
        channelId: "D0ASKER",
      }),
    ]),
  ).toEqual([
    { kind: "reply", text: await under("ja", "githubUnused"), to: null },
    { kind: "notice", text: ja.githubRefused, to: "U0ASKER" },
    {
      kind: "reply",
      text: await under("ko", "toolsUnused", "githubUnused"),
      to: null,
    },
    { kind: "notice", text: both, to: "U0ASKER" },
    { kind: "reply", text: await under("ko", "githubUnused"), to: null },
    { kind: "reply", text: `${await answer()}\n\n${both}`, to: null },
  ]);
});

test("a direct message's answer says once, under it, which servers were called on another account than the person's own", async () => {
  const ownAccountsUnused = [
    { server: "docs", reason: "not_connected", used: "agent" },
    { server: "mail", reason: "sign_in_again", used: "workspace" },
    { server: "sheets", reason: "not_connected", used: "agent" },
    { server: "tracker", reason: "sign_in_again", used: "agent" },
  ] as const;
  const inDm = { channelId: "D0ASKER", ownAccountsUnused };
  expect(await textsFor([turn(1, inDm)])).toEqual([
    {
      kind: "reply",
      text: [
        await answer(),
        "`docs`, `sheets`: 에이전트 계정으로 했어요",
        "`mail`: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
        "`tracker`: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
      ].join("\n\n"),
      to: null,
    },
  ]);
  for (const [locale, said] of [
    ["en", "`docs`, `sheets`: done on the agent's account"],
    ["ja", "`docs`, `sheets`: エージェントのアカウントで行いました"],
  ] as const) {
    const [reply] = await textsFor([turn(1, { ...inDm, locale })]);
    expect(reply?.text).toContain(said);
  }
});

test("a server with no other account to call it on is asked to be signed in to again, with a link to where", async () => {
  const signIn = (server: string) =>
    ({ server, reason: "sign_in_again", used: "none" }) as const;
  const page = "https://console.example/account#linked-accounts";
  for (const [locale, said] of [
    [
      "ko",
      `\`docs\`, \`mail\`에 다시 로그인해야 해요. 웹 콘솔의 [내 계정](${page})에서 로그인하면 다음 메시지부터 쓸 수 있어요`,
    ],
    [
      "en",
      `You need to sign in again to \`docs\`, \`mail\`. Do so under [My account](${page}) in the web console, and it works from your next message`,
    ],
    [
      "ja",
      `\`docs\`, \`mail\`に再ログインが必要です。Webコンソールの[「アカウント」](${page})からログインすると、次のメッセージから使えます`,
    ],
  ] as const) {
    const [reply, ...rest] = await textsFor([
      turn(1, {
        channelId: "D0ASKER",
        locale,
        ownAccountsUnused: [signIn("docs"), signIn("mail")],
      }),
    ]);
    expect(rest).toEqual([]);
    expect(reply?.text).toEndWith(`\n\n${said}`);
  }
  expect(ownAccountsUnusedLines("ko", [signIn("docs")])).toEqual([
    {
      tells: "ownAccountSignIn",
      servers: "`docs`",
      text: "`docs`에 다시 로그인해야 해요. 웹 콘솔의 내 계정에서 로그인하면 다음 메시지부터 쓸 수 있어요",
    },
  ]);
});

test.each(["again", "gave_up"] as const)(
  "a turn cut off with its worker (%s) says only that",
  async (cutTurnRetry) => {
    const cut: Partial<SurfaceUnansweredTurn> = {
      state: "failed",
      events: [],
      terminalReason: WORKER_OWNERSHIP_LOST_REASON,
      cutTurnRetry,
    };
    expect(await textsFor([turn(1, { ...cut, githubRefused: true })])).toEqual(
      await textsFor([turn(1, cut)]),
    );
  },
);

test("a line said to the person who asked alone carries no such line", async () => {
  expect(
    await textsFor([
      turn(1, {
        state: "failed",
        events: [],
        budgetRefusal: { owner: "user", first: false },
        budgetTellable: true,
        workspaceToolsSkipped: "shared_channel",
        githubRefused: true,
      }),
    ]),
  ).toEqual([
    { kind: "failure_notice", text: "이 부탁에는 답하지 못했어요", to: null },
    { kind: "notice", text: ko.budgetAccountUser, to: "U0ASKER" },
  ]);
});
