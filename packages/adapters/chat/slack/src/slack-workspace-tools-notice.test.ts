import { expect, test } from "bun:test";
import {
  ownAccountsUnusedLines,
  SLACK_NOTICE_MESSAGES,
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
const ACCOUNT_PAGE = "https://console.example/account#linked-accounts";
const answer = async (locale: "ko" | "ja" = "ko") =>
  (await textsFor([turn(1, { locale })]))[0]?.text ?? "";

const under = async (
  locale: "ko" | "ja",
  ...lines: ("toolsUnused" | "githubUnused")[]
) =>
  [
    await answer(locale),
    ...lines.map((line) => SLACK_NOTICE_MESSAGES[locale][`everyone.${line}`]),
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
      text: `${en.failed}\n\n${en["everyone.toolsUnused"]}`,
      to: null,
    },
    { kind: "notice", text: en.workspaceToolsSharedChannel, to: "U0ASKER" },
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
    { kind: "notice", text: ko.workspaceToolsUnconfirmed, to: "U0ASKER" },
    { kind: "reply", text: await under("ko", "toolsUnused"), to: null },
    { kind: "notice", text: ko.workspaceToolsEarlierRequester, to: "U0ASKER" },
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
  for (const locale of ["ko", "en", "ja"] as const) {
    const copy = SLACK_NOTICE_MESSAGES[locale];
    const filled = (text: string, servers: string) =>
      text
        .replace("{servers}", servers)
        .replace("{account}", `[${copy.ownAccountPage}](${ACCOUNT_PAGE})`);
    const [reply] = await textsFor([turn(1, { ...inDm, locale })]);
    expect(reply?.text.split("\n\n").slice(1)).toEqual([
      filled(copy.ownAccountNone, "`docs`, `sheets`"),
      filled(copy.ownAccountSignInWorkspace, "`mail`"),
      filled(copy.ownAccountSignInAgent, "`tracker`"),
    ]);
  }
});

test("a server with no other account to call it on is asked to be signed in to again, with a link to where", async () => {
  const signIn = (server: string) =>
    ({ server, reason: "sign_in_again", used: "none" }) as const;
  for (const locale of ["ko", "en", "ja"] as const) {
    const copy = SLACK_NOTICE_MESSAGES[locale];
    const said = copy.ownAccountSignIn
      .replace("{servers}", "`docs`, `mail`")
      .replace("{account}", `[${copy.ownAccountPage}](${ACCOUNT_PAGE})`);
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
      text: ko.ownAccountSignIn
        .replace("{servers}", "`docs`")
        .replace("{account}", ko.ownAccountPage),
    },
  ]);
});

test("a turn cut off with its worker says only that", async () => {
  const cut: Partial<SurfaceUnansweredTurn> = {
    state: "failed",
    events: [],
    terminalReason: WORKER_OWNERSHIP_LOST_REASON,
  };
  expect(await textsFor([turn(1, { ...cut, githubRefused: true })])).toEqual(
    await textsFor([turn(1, cut)]),
  );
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
        githubRefused: true,
      }),
    ]),
  ).toEqual([
    {
      kind: "failure_notice",
      text: ko["everyone.requestUnanswered"],
      to: null,
    },
    { kind: "notice", text: ko.budgetAccountUser, to: "U0ASKER" },
  ]);
});
