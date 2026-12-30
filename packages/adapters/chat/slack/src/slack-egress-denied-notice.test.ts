import { expect, test } from "bun:test";
import type {
  SurfaceOutboxEntry,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import { enqueueSlackTurnAnswers } from "./slack-outbox-enqueue.ts";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";
import { slackFactsForMembers } from "./slack-turn-facts.ts";

const turn = (
  turnId: number,
  over: Partial<SurfaceUnansweredTurn>,
): SurfaceUnansweredTurn => ({
  sessionLinkId: "link-1",
  sessionId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace-1",
  agentId: "00000000-0000-4000-8000-00000000a6e1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0OPS",
  threadTs: "100.000100",
  locale: "ko",
  turnId,
  sources: null,
  state: "completed",
  requesterSlackUserId: "U0ASKER",
  events: [{ type: "assistant", payload: { text: "done" } }],
  ...(over.egressDenied && { egressPageOpens: true }),
  ...over,
});

async function rowsFor(
  turns: SurfaceUnansweredTurn[],
  consoleOrigin: string | null = "https://console.example",
) {
  const rows: SurfaceOutboxEntry[] = [];
  await enqueueSlackTurnAnswers({
    outbox: {
      unansweredTurns: async () => turns,
      enqueue: async (entry) => {
        rows.push(entry);
        return "enqueued" as const;
      },
    },
    consoleOrigin,
    limit: 10,
  });
  return rows;
}

/** What goes out where the company's members alone read the thread. */
async function textsFor(...args: Parameters<typeof rowsFor>) {
  return (await rowsFor(...args)).map(({ kind, body }) => ({
    kind,
    text:
      body.facts === undefined
        ? body.text
        : slackFactsForMembers({ ...body, facts: body.facts }).text,
  }));
}

test("[보안] a channel's thread never has the addresses, the row for whoever asked has them in its line for members, and a direct message's in its text", async () => {
  const egressDenied = [{ host: "db.internal.example", port: 5432 }];
  const [channel, asker, direct, ...rest] = await rowsFor([
    turn(1, { egressDenied }),
    turn(2, { egressDenied, channelId: "D0ASKER" }),
  ]);
  expect(rest).toEqual([]);
  expect(channel?.surfaceUserId).toBeNull();
  expect(JSON.stringify(channel?.body)).not.toContain("db.internal.example");
  expect([asker?.kind, asker?.surfaceUserId]).toEqual(["notice", "U0ASKER"]);
  expect(asker?.body.text).not.toContain("db.internal.example");
  expect(asker?.body.facts?.[0]?.for_members).toContain("db.internal.example");
  expect(direct?.body.text).toContain("db.internal.example");
  expect(direct?.body.facts?.[0]?.for_members).toBeUndefined();
});

const SESSION =
  "https://console.example/sessions/00000000-0000-4000-8000-000000000001";

test("a turn the egress refused addresses in says so under its answer, and which to whoever asked, once, with the session on the web, in the thread's language", async () => {
  expect(
    await textsFor([
      turn(1, {}),
      turn(2, { egressDenied: [{ host: "api.example.com", port: 443 }] }),
      turn(3, {
        state: "failed",
        events: [],
        locale: "en",
        egressDenied: [
          { host: "a.example", port: 443 },
          { host: "2001:db8::1", port: 8443 },
        ],
      }),
      turn(4, {
        locale: "ja",
        // Said under the answer in a direct message alone.
        channelId: "D0ASKER",
        workspaceToolsSkipped: "requester",
        egressDenied: [{ host: "10.0.0.7", port: 5432 }],
      }),
      turn(5, { egressDenied: [] }),
    ]),
  ).toEqual([
    { kind: "reply", text: "done" },
    {
      kind: "reply",
      text: "done\n\n허용되지 않은 주소가 있어 열지 못했어요",
    },
    {
      kind: "notice",
      text: `막힌 주소: \`api.example.com:443\`. 워크스페이스 오너만 열 수 있어요. 일을 시킨 멤버와 에이전트 관리자는 웹에서 허용을 요청할 수 있어요\n[웹에서 열기](${SESSION})`,
    },
    {
      kind: "failure_notice",
      text: "We couldn't process the request right now. Try again shortly\n\nAn address that is not allowed could not be opened",
    },
    {
      kind: "notice",
      text: `Blocked addresses: \`a.example:443\`, \`[2001:db8::1]:8443\`. Only a workspace owner can open them. The member who asked for the work and an agent manager can ask for that on the web\n[Open on the web](${SESSION})`,
    },
    {
      kind: "reply",
      text: `done\n\nゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした\n\nブロックされた宛先: \`10.0.0.7:5432\`。開けるのはワークスペースオーナーだけです。作業を頼んだメンバーとエージェントの管理者は、ウェブで許可を依頼できます\n[ウェブで開く](${SESSION})`,
    },
    { kind: "reply", text: "done" },
  ]);
});

test("an address a card names already is left out of the line, and with none left only the thread is told", async () => {
  const [open, card] = ["db.example", "api.example"].map((host) => ({
    host,
    port: 443,
  }));
  if (open === undefined || card === undefined) throw new Error("no address");
  const offered = { egressDenied: [card], egressOffered: [card] };
  const both = { egressDenied: [open, card], egressOffered: [card] };
  const said = await textsFor([
    turn(1, offered),
    turn(2, { ...offered, channelId: "D0ASKER" }),
    turn(3, both),
    // The same host at another port is another address.
    turn(4, {
      egressDenied: [{ ...card, port: 8443 }],
      egressOffered: [card],
    }),
  ]);
  expect(said).toEqual([
    {
      kind: "reply",
      text: "done\n\n허용되지 않은 주소가 있어 열지 못했어요",
    },
    { kind: "reply", text: "done" },
    {
      kind: "reply",
      text: "done\n\n허용되지 않은 주소가 있어 열지 못했어요",
    },
    {
      kind: "notice",
      text: expect.stringContaining("막힌 주소: `db.example:443`. "),
    },
    {
      kind: "reply",
      text: "done\n\n허용되지 않은 주소가 있어 열지 못했어요",
    },
    {
      kind: "notice",
      text: expect.stringContaining("막힌 주소: `api.example:8443`. "),
    },
  ]);
});

test("a page Werft links is shown by its name, alone and in a direct message, and the agent's own link still says where it goes", async () => {
  const went = {
    egressDenied: [{ host: "api.example.com", port: 443 }],
    ownAccountsUnused: [
      { server: "sheets", reason: "sign_in_again", used: "none" },
    ],
  } as const satisfies Partial<SurfaceUnansweredTurn>;
  const rows = await rowsFor([
    turn(1, went),
    turn(2, {
      ...went,
      channelId: "D0ASKER",
      events: [
        {
          type: "assistant",
          payload: { text: "[My account](https://elsewhere.example/in)" },
        },
      ],
    }),
  ]);
  const drawn = rows.map(({ body, ...row }) => {
    const members =
      body.facts === undefined
        ? body
        : { ...body, ...slackFactsForMembers({ ...body, facts: body.facts }) };
    const shown = slackOutboxPresentation({ ...row, body: members });
    return shown.kind === "blocks" ? JSON.stringify(shown.blocks) : shown.kind;
  });
  const [, alone, direct] = drawn;
  for (const said of [alone, direct]) {
    expect(said).toContain(`<${SESSION}|웹에서 열기>`);
    expect(said).toContain(
      "<https://console.example/account#linked-accounts|내 계정>",
    );
  }
  expect(alone?.replaceAll(/<https?:[^|>]+\|[^>]+>/g, "")).not.toContain("://");
  expect(direct).toContain("My account (<https://elsewhere.example/in>)");
});

test("[보안] the page is linked only for a person who may open the session, alone and in a direct message", async () => {
  const went = {
    egressDenied: [{ host: "api.example.com", port: 443 }],
    egressPageOpens: null,
  };
  const said = await textsFor([
    turn(1, went),
    turn(2, { ...went, channelId: "D0ASKER" }),
  ]);
  const text = JSON.stringify(said);
  expect(text.split("api.example.com:443")).toHaveLength(3);
  expect(text).not.toContain("/sessions/");
  expect(text).not.toContain("웹에서 열기");
});

test("past five addresses the line counts the rest, and with no console it names no page", async () => {
  expect(
    await textsFor(
      [
        turn(1, {
          channelId: "D0ASKER",
          egressDenied: ["a", "b", "c", "d", "e", "f", "g"].map((name) => ({
            host: `${name}.example`,
            port: 443,
          })),
        }),
      ],
      null,
    ),
  ).toEqual([
    {
      kind: "reply",
      text: "done\n\n막힌 주소: `a.example:443`, `b.example:443`, `c.example:443`, `d.example:443`, `e.example:443` 외 2곳. 워크스페이스 오너만 열 수 있어요. 일을 시킨 멤버와 에이전트 관리자는 웹에서 허용을 요청할 수 있어요",
    },
  ]);
});

test("where someone outside the company may read it, the line names no address and no page", async () => {
  const egressDenied = [{ host: "db.internal.example", port: 5432 }];
  const said = await textsFor(
    (["ko", "en", "ja"] as const).map((locale, i) =>
      turn(i + 1, { locale, egressDenied, egressWithheld: true }),
    ),
  );
  expect(JSON.stringify(said)).not.toContain("db.internal.example");
  expect(JSON.stringify(said)).not.toContain("/sessions/");
  expect(said.filter(({ kind }) => kind === "notice")).toEqual(
    [
      "막힌 바깥 주소가 있어요. 에이전트 관리자가 콘솔의 접속 기록에서 볼 수 있어요.",
      "Some outside addresses were blocked. An agent manager can see them in the console under Access log.",
      "ブロックされた外部の宛先があります。エージェント管理者がコンソールの「アクセス記録」で確認できます。",
    ].map((text) => ({ kind: "notice", text })),
  );
});

test("a turn whose worker was lost says so on its card, without blocked addresses", async () => {
  const [row] = await textsFor([
    turn(1, {
      state: "failed",
      events: [],
      terminalReason: "storage_unavailable",
      egressDenied: [{ host: "api.example.com", port: 443 }],
    }),
  ]);
  expect(row?.text).not.toContain("api.example.com");
});

test("a line said to the person who asked alone carries no blocked addresses", async () => {
  expect(
    await textsFor([
      turn(1, {
        state: "failed",
        events: [],
        budgetRefusal: { owner: "user", first: false },
        budgetTellable: true,
        egressDenied: [{ host: "api.example.com", port: 443 }],
      }),
    ]),
  ).toEqual([
    { kind: "failure_notice", text: "이 부탁에는 답하지 못했어요" },
    {
      kind: "notice",
      text: "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀려요",
    },
  ]);
});
