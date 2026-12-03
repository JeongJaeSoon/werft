import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fake-slack-api";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createRowDelivery } from "./outbox-delivery.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import {
  dropOutOfScopeSlackRefs,
  guardSlackOutboxBody,
  slackOutboxScope,
  slackOutboxText,
  stripSlackGroupMentions,
} from "./slack-outbox-render.ts";

// v2.4 9-1 G7 and A3: what the outbox sends names no group, and links or
// names no Slack channel outside the conversation it speaks in.

const TEAM = "T08TEAM111";
const HERE = "C08HERE111";
const ELSEWHERE = "C08AWAY222";
// A private channel's and a DM's id, outside the conversation too.
const PRIVATE = "G08PRIV333";
const DIRECT = "D08DIRECT4";
const SCOPE = { teamId: TEAM, channelId: HERE };
const here = `https://acme.slack.com/archives/${HERE}/p1700000000000100`;
const away = `https://acme.slack.com/archives/${ELSEWHERE}/p1700000000000200`;

describe("stripSlackGroupMentions", () => {
  test("keeps a person's mention, an address and mentions in code", () => {
    const text =
      "<@U0ADA> wrote to ops@here.example: `@here <!here>` and ```\n@channel\n```";
    expect(stripSlackGroupMentions(text)).toBe(text);
  });
});

describe("dropOutOfScopeSlackRefs", () => {
  test("keeps the conversation's own channel", () => {
    const text = `see ${here}, <${here}|this>, [this](${here}), <#${HERE}> and ${HERE}`;
    expect(dropOutOfScopeSlackRefs(text, SCOPE)).toEqual({ text, dropped: [] });
  });

  test("keeps links that name no channel, and other sites", () => {
    const text =
      "https://api.slack.com/methods/chat.postMessage and https://github.com/acme/C08AWAY222x";
    expect(dropOutOfScopeSlackRefs(text, SCOPE).text).toBe(text);
  });

  test("with no scope every Slack channel is outside", () => {
    expect(dropOutOfScopeSlackRefs(`a ${here} b`, null)).toEqual({
      text: "a  b",
      dropped: [HERE],
    });
  });
});

function claim(over: Partial<SurfaceOutboxClaim> = {}): SurfaceOutboxClaim {
  return {
    id: "row-1",
    claimToken: "fence-1",
    attempts: 1,
    workspaceId: "ws-1",
    agentId: "agent-1",
    slackAppId: SLACK_APP,
    installationId: "installation-1",
    kind: "reply",
    channelId: HERE,
    threadTs: "1700000000.000100",
    slackUserId: null,
    sessionId: "session-1",
    sessionLinkId: null,
    body: { text: "Done." },
    dedupeKey: "reply:1",
    conversationScope: { kind: "channel", teamId: TEAM, channelId: HERE },
    ...over,
  };
}

describe("slackOutboxScope", () => {
  test("a DM's scope is the row's own DM channel", () => {
    const dm = { kind: "dm" as const, teamId: TEAM, channelId: null };
    expect(
      slackOutboxScope({ channelId: "D08DM00001", conversationScope: dm }),
    ).toEqual({ teamId: TEAM, channelId: "D08DM00001" });
    expect(
      slackOutboxScope({ channelId: "U08ADA0001", conversationScope: dm }),
    ).toBeNull();
    expect(
      slackOutboxScope({ channelId: HERE, conversationScope: null }),
    ).toBeNull();
  });
});

describe("guardSlackOutboxBody", () => {
  test("a person's instruction loses its group mentions only", () => {
    for (const kind of ["instruction", "input_mirror"] as const) {
      const body = {
        text: `<!here> see ${away}`,
        sender: { username: "Ada (web)" },
      };
      expect(guardSlackOutboxBody(claim({ kind, body }))).toEqual({
        body: { ...body, text: `see ${away}` },
        dropped: [],
      });
    }
  });

  test("what the outbox sends names no group and no channel outside its conversation, keeps the rest, and guarding it again changes nothing", () => {
    const OTHER_TEAM = "T09OTHER22";
    // Each piece the guard takes out, and the ids outside the conversation it
    // names. Group mentions name none.
    const OUTSIDE: [piece: string, ids: string[]][] = [
      ["<!here>", []],
      ["<!channel>", []],
      ["<!everyone>", []],
      ["<!here|here>", []],
      ["<!subteam^S0ONCALL|@oncall>", []],
      ["<!subteam^S0ONCALL>", []],
      ["@here", []],
      ["@channel", []],
      ["@everyone", []],
      ["@Here", []],
      ["@CHANNEL", []],
      ["<!HERE>", []],
      ["<!Channel|channel>", []],
      [away, [ELSEWHERE]],
      [`<${away}|that thread>`, [ELSEWHERE]],
      [`[that](${away})`, [ELSEWHERE]],
      [`<#${ELSEWHERE}|ops>`, [ELSEWHERE]],
      [`<#${ELSEWHERE}>`, [ELSEWHERE]],
      [ELSEWHERE, [ELSEWHERE]],
      [PRIVATE, [PRIVATE]],
      [`<#${DIRECT}>`, [DIRECT]],
      [`https://acme.slack.com/archives/${PRIVATE}/p1`, [PRIVATE]],
      [`https://app.slack.com/client/${OTHER_TEAM}/${HERE}`, [OTHER_TEAM]],
      [`slack://channel?team=${TEAM}&id=${ELSEWHERE}`, [ELSEWHERE]],
      [`[${ELSEWHERE}](https://example.com)`, [ELSEWHERE]],
      [`<https://example.com|${away}>`, [ELSEWHERE]],
      ["https://acme.slack.com/archives/%4308AWAY222/p1", [ELSEWHERE]],
      [
        `https://acme.slack.com/archives/${ELSEWHERE.toLowerCase()}`,
        [ELSEWHERE],
      ],
      ["acme.slack.com/archives/%25%34308AWAY222", [ELSEWHERE]],
      ["HTTPS://ACME.SLACK.COM/archives/%4308AWAY222", [ELSEWHERE]],
      [`https://example.com/#${ELSEWHERE}`, [ELSEWHERE]],
      [`${here}#${ELSEWHERE}`, [ELSEWHERE]],
      [`https://acme.slack.com:bad/archives/${ELSEWHERE}`, [ELSEWHERE]],
      [`_${ELSEWHERE}_`, [ELSEWHERE]],
      [`${here}?x=%ZZ#%4308AWAY222`, [ELSEWHERE]],
      [`<${ELSEWHERE}>`, [ELSEWHERE]],
      [`https://example.com/${ELSEWHERE}`, [ELSEWHERE]],
    ];
    // Pieces that vanish whole, so the text either side of them joins.
    const INNER: [piece: string, ids: string[]][] = [
      ["<!here>", []],
      [`[x](${away})`, [ELSEWHERE]],
      [`<#${ELSEWHERE}|ops>`, [ELSEWHERE]],
      [`<${away}|that>`, [ELSEWHERE]],
    ];
    // What a removal may join into: a group word, or the channel id cut
    // where neither half reads as an id of its own.
    const joined = fc
      .tuple(
        fc.constantFrom("@here", "@channel", "@everyone", ELSEWHERE),
        fc.integer({ min: 1, max: 7 }),
        fc.constantFrom(...INNER),
      )
      .map(([word, at, [inner, ids]]): [string, string[]] => {
        const cut = Math.min(at, word.length - 1);
        return [
          word.slice(0, cut) + inner + word.slice(cut),
          word === ELSEWHERE ? [...ids, ELSEWHERE] : ids,
        ];
      });
    const CODE = ["`@here <!here>`", "```\n@channel\n```"];
    const KEPT = [
      "<@U0ADA>",
      here,
      `<${here}|this>`,
      `[this](${here})`,
      `<#${HERE}>`,
      HERE,
      "ops@here.example",
      "https://api.slack.com/methods/chat.postMessage",
      "https://github.com/acme/C08AWAY222x",
      "look",
      "done.",
      ...CODE,
    ];
    type Piece = { text: string; ids: string[]; kept: boolean; top: boolean };
    const piece = fc.oneof(
      fc
        .constantFrom(...OUTSIDE)
        .map(([text, ids]): Piece => ({ text, ids, kept: false, top: true })),
      joined.map(
        ([text, ids]): Piece => ({ text, ids, kept: false, top: false }),
      ),
      fc
        .constantFrom(...KEPT)
        .map((text): Piece => ({ text, ids: [], kept: true, top: false })),
    );
    type Case = {
      kind: SurfaceOutboxClaim["kind"];
      text: string;
      kept: string[];
      refs: string[];
      ids: string[];
      posted?: string;
    };
    const cases: fc.Arbitrary<Case> = fc
      .tuple(
        fc.constantFrom<SurfaceOutboxClaim["kind"]>(
          "reply",
          "conversation_reply",
          "instruction",
          "input_mirror",
        ),
        fc.array(fc.tuple(piece, fc.constantFrom(" ", "\n", " . ", ", ")), {
          minLength: 1,
          maxLength: 8,
        }),
      )
      .map(([kind, pieces]) => ({
        kind,
        text: pieces.map(([p, gap]) => p.text + gap).join(""),
        kept: pieces.filter(([p]) => p.kept).map(([p]) => p.text),
        refs: pieces
          .filter(([p]) => p.top && p.ids.length > 0)
          .map(([p]) => p.text),
        ids: [...new Set(pieces.flatMap(([p]) => p.ids))],
      }));

    const reply = (
      text: string,
      posted: string,
      ids: string[] = [],
    ): [Case] => [{ kind: "reply", text, kept: [], refs: [], ids, posted }];
    const examples = [
      reply("<!here> look", "look"),
      reply("look <!channel>", "look"),
      reply("a <!everyone> b", "a b"),
      reply("a <!here|here> b", "a b"),
      reply("ask <!subteam^S0ONCALL|@oncall> now", "ask now"),
      reply("ask <!subteam^S0ONCALL> now", "ask now"),
      reply("@here look", "look"),
      reply("hey @channel, look", "hey, look"),
      reply("a @everyone b", "a b"),
      reply("a <!HERE> b", "a b"),
      reply("ping _@channel_ now", "ping __ now"),
      reply(`see ${away}.`, "see .", [ELSEWHERE]),
      reply(`see <${away}|that thread>`, "see ", [ELSEWHERE]),
      reply(`see [that](${away})`, "see ", [ELSEWHERE]),
      reply(`see <#${ELSEWHERE}|ops>`, "see ", [ELSEWHERE]),
      reply(`see ${ELSEWHERE}`, "see ", [ELSEWHERE]),
      reply(`see ${PRIVATE}`, "see ", [PRIVATE]),
      reply(`see <#${DIRECT}>`, "see ", [DIRECT]),
      reply(`see https://app.slack.com/client/T09OTHER22/${HERE}`, "see ", [
        "T09OTHER22",
      ]),
      reply(`see slack://channel?team=${TEAM}&id=${ELSEWHERE}`, "see ", [
        ELSEWHERE,
      ]),
      reply(`see [${ELSEWHERE}](https://example.com)`, "see ", [ELSEWHERE]),
      reply(`see <https://example.com|${away}>`, "see ", [ELSEWHERE]),
      reply("see https://acme.slack.com/archives/%4308AWAY222/p1", "see ", [
        ELSEWHERE,
      ]),
      reply(
        `see https://acme.slack.com/archives/${ELSEWHERE.toLowerCase()}`,
        "see ",
        [ELSEWHERE],
      ),
      reply("see acme.slack.com/archives/%4308AWAY222", "see ", [ELSEWHERE]),
      reply("see HTTPS://ACME.SLACK.COM/archives/%4308AWAY222", "see ", [
        ELSEWHERE,
      ]),
      reply(`see https://example.com/#${ELSEWHERE}`, "see ", [ELSEWHERE]),
      reply(`see ${here}#${ELSEWHERE}`, "see ", [ELSEWHERE]),
      reply(`see https://acme.slack.com:bad/archives/${ELSEWHERE}`, "see ", [
        ELSEWHERE,
      ]),
      reply(`see _${ELSEWHERE}_`, "see __", [ELSEWHERE]),
      reply(`see ${here}?x=%ZZ#%4308AWAY222`, "see ", [ELSEWHERE]),
      reply(`see <${ELSEWHERE}>`, "see ", [ELSEWHERE]),
      reply(`see https://example.com/${ELSEWHERE}`, "see ", [ELSEWHERE]),
      reply(`@cha[x](${away})nnel look`, "look", [ELSEWHERE]),
      reply("@cha<!here>nnel look", "look"),
      reply("C08AW<!here>AY222 look", " look", [ELSEWHERE]),
    ];

    // As Slack and a browser read it: percent-encoding undone, any case.
    const decoded = (text: string) => {
      let value = text;
      for (let pass = 0; pass < 5; pass++) {
        value = value.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        );
      }
      return value;
    };
    const word = (id: string) =>
      new RegExp(`(?<![A-Za-z0-9])${id}(?![A-Za-z0-9])`, "i");
    const GROUP =
      /<!(?:here|channel|everyone)|<!subteam\^|(?<![A-Za-z0-9@.])@(?:here|channel|everyone)(?![A-Za-z0-9])/i;
    const count = (text: string, part: string) => text.split(part).length - 1;

    assertProperty(
      fc.property(cases, ({ kind, text, kept, refs, ids, posted }) => {
        const guarded = guardSlackOutboxBody(claim({ kind, body: { text } }));
        const sent = guarded.body.text;
        if (posted !== undefined) expect(sent).toBe(posted);
        // Code shows a mention as written, and Slack does not run it there.
        expect(
          CODE.reduce((rest, code) => rest.replaceAll(code, ""), sent),
        ).not.toMatch(GROUP);
        for (const part of new Set(kept)) {
          expect(count(sent, part)).toBeGreaterThanOrEqual(
            count(kept.join(" "), part),
          );
        }
        expect(
          guardSlackOutboxBody(claim({ kind, body: { text: sent } })).body.text,
        ).toBe(sent);
        if (kind === "instruction" || kind === "input_mirror") {
          // A person's own words keep their links; only groups go.
          expect(guarded.dropped).toEqual([]);
          for (const ref of refs) expect(sent).toContain(ref);
          return;
        }
        expect(new Set(guarded.dropped)).toEqual(new Set(ids));
        for (const id of [ELSEWHERE, PRIVATE, DIRECT, OTHER_TEAM]) {
          expect(decoded(sent)).not.toMatch(word(id));
        }
      }),
      { examples },
    );
  });

  test("a card's own blocks and text go as they are", () => {
    const body = { text: `<!here> ${away}`, blocks: [{ type: "divider" }] };
    expect(
      guardSlackOutboxBody(claim({ kind: "input_notice", body })).body,
    ).toBe(body);
  });
});

const BOT = "bot-guard";
const SLACK_APP = "slack-app-guard";
const fakeSlack = startFakeSlackApi();
beforeAll(() => {
  fakeSlack.apps.set(SLACK_APP, {
    appId: SLACK_APP,
    clientId: "client",
    clientSecret: "client-secret",
    signingSecret: "signing-secret",
    manifest: null,
    botTokens: [BOT],
  });
});
afterAll(() => fakeSlack.stop());

async function send(row: SurfaceOutboxClaim) {
  fakeSlack.messages.length = 0;
  const warned: {
    message: string;
    fields: Record<string, unknown> | undefined;
  }[] = [];
  const delivery = createRowDelivery({
    slack: createSlackBotApi({ apiUrl: fakeSlack.url }),
    botToken: async () => BOT,
    consoleOrigin: null,
    logger: { warn: (message, fields) => warned.push({ message, fields }) },
  });
  const outcome = await delivery.direct({
    row,
    attempts: row.attempts,
    begin: async () => true,
  });
  return { outcome, posted: fakeSlack.messages.map((m) => m.text), warned };
}

describe("the outbox sends the guarded text", () => {
  test("a reply reaches Slack without group mentions or another channel", async () => {
    const { outcome, posted, warned } = await send(
      claim({
        body: {
          text: `<!channel> Done <@U0ADA>: ${here} and <${away}|the other one>`,
          mention_user_ids: ["U0ADA"],
        },
      }),
    );
    expect(outcome.kind).toBe("sent");
    expect(posted).toEqual([`Done <@U0ADA>: ${here} and `]);
    expect(warned).toEqual([
      {
        message: "Slack send dropped references outside its conversation",
        fields: {
          id: "row-1",
          kind: "reply",
          channel_id: HERE,
          session_id: "session-1",
          dropped: [ELSEWHERE],
        },
      },
    ]);
  });

  test("a reply of its own channel only goes as it is, unlogged", async () => {
    const text = `Done: ${here}`;
    const { posted, warned } = await send(claim({ body: { text } }));
    expect(posted).toEqual([slackOutboxText({ text })]);
    expect(warned).toEqual([]);
  });

  test("what the Markdown render joins is guarded too", async () => {
    const away = "# C08AW**AY**222 @cha**nn**el";
    const { posted, warned } = await send(claim({ body: { text: away } }));
    expect(posted.join("")).not.toContain(ELSEWHERE);
    expect(posted.join("")).not.toContain("@channel");
    expect(warned[0]?.fields?.dropped).toEqual([ELSEWHERE]);
    const table = "| a |\n| --- |\n| # @cha**nn**el |";
    await send(claim({ body: { text: table } }));
    expect(JSON.stringify(fakeSlack.messages)).not.toContain("@channel");
  });

  test("a reply the guard empties still says it is done", async () => {
    for (const text of ["<!here>", ELSEWHERE, "# @cha**nn**el"]) {
      const { outcome, posted } = await send(
        claim({ body: { text, locale: "en" } }),
      );
      expect(outcome.kind).toBe("sent");
      expect(posted).toEqual(["The answer is done. See it on the web"]);
    }
  });

  test("a reply of marks alone that the guard left whole goes as it is", async () => {
    for (const text of ["`||`", "`*`", "---"]) {
      const { posted } = await send(claim({ body: { text, locale: "en" } }));
      expect(posted).toEqual([slackOutboxText({ text, locale: "en" })]);
    }
  });

  test("a table reply's blocks are guarded too", async () => {
    const text = `<!here> ${away}\n\n| a | b |\n| --- | --- |\n| 1 | 2 |`;
    await send(claim({ body: { text } }));
    const sent = JSON.stringify(fakeSlack.messages);
    expect(sent).not.toContain("!here");
    expect(sent).not.toContain(ELSEWHERE);
  });
});
