import { expect, test } from "bun:test";
import { egressDeniedText, SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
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

const { ko, en, ja } = SLACK_NOTICE_MESSAGES;
/** What the thread hears under an answer, of no address. */
const UNDER = `done\n\n${ko["everyone.addressesUnopened"]}`;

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
    { kind: "reply", text: UNDER },
    {
      kind: "notice",
      text: `${ko.egressDenied.replace("{hosts}", "`api.example.com:443`")}\n[웹에서 열기](${SESSION})`,
    },
    {
      kind: "failure_notice",
      text: `${en.failed}\n\n${en["everyone.addressesUnopened"]}`,
    },
    {
      kind: "notice",
      text: `${en.egressDenied.replace("{hosts}", "`a.example:443`, `[2001:db8::1]:8443`")}\n[Open on the web](${SESSION})`,
    },
    {
      kind: "reply",
      text: `done\n\n${ja.workspaceToolsRequester}\n\n${ja.egressDenied.replace("{hosts}", "`10.0.0.7:5432`")}\n[${ja.egressDeniedPage}](${SESSION})`,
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
    { kind: "reply", text: UNDER },
    { kind: "reply", text: "done" },
    { kind: "reply", text: UNDER },
    { kind: "notice", text: egressDeniedText("ko", [open], SESSION) },
    { kind: "reply", text: UNDER },
    {
      kind: "notice",
      text: egressDeniedText("ko", [{ ...card, port: 8443 }], SESSION),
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
      text: `done\n\n${ko.egressDenied.replace("{hosts}", "`a.example:443`, `b.example:443`, `c.example:443`, `d.example:443`, `e.example:443` 외 2곳")}`,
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
    [ko, en, ja].map(({ egressDeniedWithheld }) => ({
      kind: "notice",
      text: egressDeniedWithheld,
    })),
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
    { kind: "failure_notice", text: ko["everyone.requestUnanswered"] },
    { kind: "notice", text: ko.budgetAccountUser },
  ]);
});
