import { describe, expect, test } from "bun:test";
import type { McpRefusal } from "@werft-ai/contracts";
import type {
  SurfaceOutboxBody,
  SurfaceOutboxEntry,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import { enqueueSlackTurnAnswers } from "./slack-outbox-enqueue.ts";
import {
  slackOutboxAiLabel,
  slackOutboxPresentation,
  slackOutboxText,
} from "./slack-outbox-render.ts";
import { slackFactsForMembers, withSlackFacts } from "./slack-turn-facts.ts";

const turn = (over: Partial<SurfaceUnansweredTurn>): SurfaceUnansweredTurn => ({
  sessionLinkId: "link-1",
  sessionId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0OPS",
  threadTs: "100.000100",
  locale: "ko",
  turnId: 1,
  sources: null,
  state: "completed",
  requesterSlackUserId: "U0ASKER",
  events: [{ type: "assistant", payload: { text: "다 했어요." } }],
  ...over,
});

async function rowsFor(over: Partial<SurfaceUnansweredTurn>) {
  const rows: SurfaceOutboxEntry[] = [];
  await enqueueSlackTurnAnswers({
    outbox: {
      unansweredTurns: async () => [turn(over)],
      enqueue: async (entry) => {
        rows.push(entry);
        return "enqueued" as const;
      },
    },
    consoleOrigin: null,
    limit: 10,
  });
  return rows;
}

const forMembers = (body: SurfaceOutboxBody): SurfaceOutboxBody =>
  body.facts === undefined
    ? body
    : { ...body, ...slackFactsForMembers({ ...body, facts: body.facts }) };

/** Each block's words, a grey line marked with ">". */
function drawn(row: { kind: string; body: SurfaceOutboxBody } | undefined) {
  if (row === undefined) return [];
  const claim = row as Parameters<typeof slackOutboxPresentation>[0];
  const shown = slackOutboxPresentation(
    claim,
    undefined,
    slackOutboxAiLabel(claim, { requestedBy: null }),
  );
  if (shown.kind !== "blocks") return [shown.kind];
  return (
    shown.blocks as {
      type: string;
      text?: { text: string };
      elements?: { text: string }[];
    }[]
  ).map((block) =>
    block.type === "context"
      ? `> ${block.elements?.map(({ text }) => text).join(" ")}`
      : (block.text?.text ?? block.type),
  );
}

const AI = "> AI 에이전트 · Werft";

describe("[보안] a server that did not take a call, as the thread reads it", () => {
  const CASES: [string, McpRefusal, string, string][] = [
    [
      "the agent's account signed out",
      { server: "Linear", reason: "reconnect", account: "agent" },
      "🚫 연결된 도구 하나를 쓰지 못했어요",
      "🚫 Linear 연결이 풀려 있었어요",
    ],
    [
      "no account of the agent's",
      { server: "Linear", reason: "no_account" },
      "🚫 연결된 도구 하나를 쓰지 못했어요",
      "🚫 Linear 연결이 없어요",
    ],
    [
      "refused to the workspace's account",
      { server: "Linear", reason: "forbidden", account: "workspace" },
      "🚫 연결된 도구 하나를 쓰지 못했어요",
      "🚫 Linear에서 이 일을 거절했어요",
    ],
    [
      "a tool set not to be used",
      { server: "Linear", reason: "blocked" },
      "🚫 연결된 도구 하나를 쓰지 못했어요",
      "🚫 Linear의 이 도구는 쓰지 못하게 설정되어 있어요. 필요하면 에이전트 관리자에게 물어봐 주세요.",
    ],
    [
      "a key made by someone not on the agent's side",
      { server: "Linear", reason: "new_key" },
      "🚫 이 API 키로는 에이전트에 연결된 서비스를 쓸 수 없어요. 에이전트의 팀 사람이나 에이전트 관리자가 새 키를 만들어 다시 시켜 주세요",
      "🚫 이 API 키로는 에이전트에 연결된 서비스를 쓸 수 없어요. 에이전트의 팀 사람이나 에이전트 관리자가 새 키를 만들어 다시 시켜 주세요",
    ],
    ...(
      [
        ["signed out", { reason: "reconnect", account: "own" }],
        ["refused", { reason: "forbidden", account: "own" }],
        ["not connected", { reason: "not_connected" }],
      ] as const
    ).map(([name, refusal]): (typeof CASES)[number] => [
      `an account of the asker's own, ${name}`,
      { server: "Linear", ...refusal },
      "🚫 <@U0ASKER> 님의 확인이 필요한 부분은 하지 못했어요.",
      "🚫 <@U0ASKER> 님의 확인이 필요한 부분은 하지 못했어요.",
    ]),
  ];
  test.each(CASES)("%s", async (_name, refusal, outside, members) => {
    const rows = await rowsFor({ mcpRefusals: [refusal] });
    // The asker's own line went as the call was refused.
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error("no row");
    expect(drawn(row)).toEqual(["다 했어요.", `> ${outside}`, AI]);
    expect(row.body.text).not.toContain("Linear");
    expect(drawn({ ...row, body: forMembers(row.body) })).toEqual([
      "다 했어요.",
      `> ${members}`,
      AI,
    ]);
  });

  test("says nothing of it in a direct message, where its own line did", async () => {
    const [row] = await rowsFor({
      channelId: "D0ASKER",
      mcpRefusals: [{ server: "Linear", reason: "no_account" }],
    });
    expect(row?.body.text).toBe("다 했어요.");
  });

  test("names no one where no one asked", async () => {
    const [row] = await rowsFor({
      requesterSlackUserId: null,
      mcpRefusals: [{ server: "Linear", reason: "not_connected" }],
    });
    expect(row?.body.text).toBe(
      "다 했어요.\n\n연결된 도구 하나를 쓰지 못했어요",
    );
  });

  test("two of them that read the same to all are said once, and each to members", async () => {
    const [row] = await rowsFor({
      mcpRefusals: ["Jira", "Linear"].map((server) => ({
        server,
        reason: "no_account" as const,
      })),
    });
    if (row === undefined) throw new Error("no row");
    expect(row.body.text).toBe(
      "다 했어요.\n\n연결된 도구 하나를 쓰지 못했어요",
    );
    expect(forMembers(row.body).text).toBe(
      "다 했어요.\n\nJira 연결이 없어요\n\nLinear 연결이 없어요",
    );
  });
});

test("[보안] a server used on another account is named to members alone, and the asker's own sign-in to them alone", async () => {
  const [row, alone, ...rest] = await rowsFor({
    ownAccountsUnused: [
      { server: "docs", reason: "not_connected", used: "agent" },
      { server: "mail", reason: "sign_in_again", used: "workspace" },
      { server: "sheets", reason: "sign_in_again", used: "none" },
    ],
  });
  if (row === undefined || alone === undefined) throw new Error("no row");
  expect(rest).toEqual([]);
  expect(drawn(row)).toEqual([
    "다 했어요.",
    "> 🚫 <@U0ASKER> 님의 확인이 필요한 부분은 하지 못했어요.",
    AI,
  ]);
  expect(drawn({ ...row, body: forMembers(row.body) })).toEqual([
    "다 했어요.",
    "> `docs`: 에이전트 계정으로 했어요",
    "> ℹ️ `mail`: 워크스페이스 계정으로 했어요",
    "> 🚫 <@U0ASKER> 님의 확인이 필요한 부분은 하지 못했어요.",
    AI,
  ]);
  expect(JSON.stringify(row.body)).not.toMatch(/sheets|다시 로그인/);
  expect([alone.kind, alone.surfaceUserId]).toEqual(["notice", "U0ASKER"]);
  expect(drawn(alone)).toEqual([
    "> ℹ️ `mail`: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했어요. 웹 콘솔의 내 계정에서 다시 로그인할 수 있어요",
    "> 👉 `sheets`에 다시 로그인해야 해요. 웹 콘솔의 내 계정에서 로그인하면 다음 메시지부터 쓸 수 있어요",
  ]);
});

test("the text says each fact without its sign, and a fact the guard changed stays in the answer", async () => {
  const [row] = await rowsFor({
    githubRefused: true,
    startedOver: { outsideUnknown: false },
  });
  if (row === undefined) throw new Error("no row");
  const said = [
    "다 했어요.",
    "앞의 시도는 답하기 전에 끊겼어요. 이 스레드를 읽고 새로 시작했어요.",
    "GitHub 도구는 쓰지 않았어요",
  ];
  expect(slackOutboxText(row.body)).toBe(said.join("\n\n"));
  expect(drawn(row)).toEqual([
    "다 했어요.",
    `> ${said[1]}`,
    `> 🚫 ${said[2]}`,
    AI,
  ]);
  const changed = row.body.text.replace("GitHub", "…");
  expect(drawn({ ...row, body: { ...row.body, text: changed } })).toEqual([
    changed,
    AI,
  ]);
});

test("a row or a fact with a notice's name this release does not know goes as one with no name", () => {
  const named = (tells: string | null) => {
    const facts = [{ tells: tells as never, text: "A fact." }];
    return [
      slackOutboxPresentation({
        kind: "failure_notice",
        body: {
          text: "Said.",
          look: "notice",
          ...(tells === null ? {} : { tells: tells as never }),
        },
      }),
      slackOutboxPresentation({
        kind: "reply",
        body: withSlackFacts("Done.", facts),
      }),
    ];
  };
  const unnamed = named(null);
  expect(unnamed.map(({ kind }) => kind)).toEqual(["blocks", "blocks"]);
  expect(named("notice.of_a_newer_release")).toEqual(unnamed);
  // A name every object answers to is no notice either.
  expect(named("toString")).toEqual(unnamed);
});

test("a body whose facts say nothing to all is its own words", () => {
  const facts = [{ tells: null, text: "", for_members: "Named." }];
  const body = withSlackFacts("Done.", facts);
  expect(body).toEqual({ text: "Done.", facts });
  expect(slackFactsForMembers({ ...body, facts }).text).toBe("Done.\n\nNamed.");
});
