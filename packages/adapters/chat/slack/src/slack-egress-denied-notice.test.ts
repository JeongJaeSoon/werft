import { expect, test } from "bun:test";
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
      body.for_members === undefined
        ? body.text
        : body.text.replace(body.tail ?? body.text, () =>
            String(body.for_members),
          ),
  }));
}

test("a channel's row has the addresses in its line for members, a direct message's in its text", async () => {
  const egressDenied = [{ host: "db.internal.example", port: 5432 }];
  const [channel, direct] = await rowsFor([
    turn(1, { egressDenied }),
    turn(2, { egressDenied, channelId: "D0ASKER" }),
  ]);
  expect(channel?.body.text).not.toContain("db.internal.example");
  expect(channel?.body.for_members).toContain("db.internal.example");
  expect(direct?.body.text).toContain("db.internal.example");
  expect(direct?.body.for_members).toBeUndefined();
});

const ACCESS =
  "https://console.example/agents/00000000-0000-4000-8000-00000000a6e1?tab=connect#con-addr";

test("a turn the egress refused addresses in says which under its answer, once, with the agent's access page, in the thread's language", async () => {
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
      text: `done\n\n막힌 주소: \`api.example.com:443\`. 워크스페이스 어드민만 열 수 있고, 에이전트 관리자는 허용을 요청할 수 있어요\n${ACCESS}`,
    },
    {
      kind: "failure_notice",
      text: `We couldn't process the request right now. Try again shortly\n\nBlocked addresses: \`a.example:443\`, \`[2001:db8::1]:8443\`. Only a workspace admin can open them; an agent admin can ask for that\n${ACCESS}`,
    },
    {
      kind: "reply",
      text: `done\n\nゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした\n\nブロックされた宛先: \`10.0.0.7:5432\`。開けるのはワークスペースの管理者だけで、エージェントの管理者は許可を依頼できます\n${ACCESS}`,
    },
    { kind: "reply", text: "done" },
  ]);
});

test("past five addresses the line counts the rest, and with no console it names no page", async () => {
  expect(
    await textsFor(
      [
        turn(1, {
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
      text: "done\n\n막힌 주소: `a.example:443`, `b.example:443`, `c.example:443`, `d.example:443`, `e.example:443` 외 2곳. 워크스페이스 어드민만 열 수 있고, 에이전트 관리자는 허용을 요청할 수 있어요",
    },
  ]);
});

test("where someone outside the company may read it, the line names no address and no page", async () => {
  const egressDenied = [{ host: "db.internal.example", port: 5432 }];
  expect(
    await textsFor(
      (["ko", "en", "ja"] as const).map((locale, i) =>
        turn(i + 1, { locale, egressDenied, egressWithheld: true }),
      ),
    ),
  ).toEqual(
    [
      "막힌 바깥 주소가 있어요. 에이전트 관리자가 콘솔의 막힌 기록에서 볼 수 있어요.",
      "Some outside addresses were blocked. An agent admin can see them in the console's Refusal log.",
      "ブロックされた外部の宛先があります。エージェント管理者がコンソールの「拒否の記録」で確認できます。",
    ].map((line) => ({ kind: "reply", text: `done\n\n${line}` })),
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
    {
      kind: "notice",
      text: "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀려요",
    },
  ]);
});
