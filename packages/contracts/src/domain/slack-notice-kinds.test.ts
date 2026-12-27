import { describe, expect, test } from "bun:test";
import {
  SLACK_NOTICE_KINDS,
  SLACK_NOTICE_SIGNS,
  type SlackNoticeName,
  slackNoticeSaid,
  slackNoticeShown,
} from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";
import {
  SLACK_PUBLIC_LINES,
  type SlackPublicLine,
  slackPublicLineText,
} from "./slack-public-lines.ts";

const LOCALES = ["ko", "en", "ja"] as const;

const NOTICES = Object.entries(SLACK_NOTICE_KINDS).flatMap(([name, said]) =>
  said.kind === "part"
    ? []
    : [[name, slackNoticeShown(name as SlackNoticeName)] as const],
);

describe("the standard of a notice", () => {
  test("a person's turn is a message, one kept to a person or going on is a grey line that goes, and the rest stay in grey", () => {
    expect(slackNoticeShown("workerGone")).toEqual({
      kind: "turn",
      sign: "stopped",
      to: "everyone",
      look: "message",
      later: "result",
      everyone: null,
    });
    expect(slackNoticeShown("cutTurnRetrying")).toMatchObject({
      to: "everyone",
      look: "grey",
      later: "gone",
    });
    expect(slackNoticeShown("noRequestRight")).toMatchObject({
      to: "one",
      look: "grey",
      later: "gone",
    });
    expect(slackNoticeShown("failed")).toMatchObject({
      to: "everyone",
      look: "grey",
      later: "stays",
    });
  });

  test("a direct message is the whole of what its person is told, so it is never small and grey", () => {
    for (const [, shown] of NOTICES)
      if (shown.to === "dm") expect(shown.look).toBe("message");
  });

  test("each notice opens with one of six signs", () => {
    expect(Object.values(SLACK_NOTICE_SIGNS)).toEqual([
      "👉",
      "⏳",
      "✅",
      "🚫",
      "🛑",
      "ℹ️",
    ]);
    for (const [, { sign }] of NOTICES)
      expect(SLACK_NOTICE_SIGNS[sign]).toBeDefined();
  });

  test("words hold no sign of their own: the notice's is put before them", () => {
    const signs = Object.values(SLACK_NOTICE_SIGNS);
    for (const locale of LOCALES)
      for (const words of [
        SLACK_NOTICE_MESSAGES[locale],
        SLACK_PUBLIC_LINES[locale],
      ])
        for (const [name, text] of Object.entries(words))
          expect([name, signs.filter((sign) => text.includes(sign))]).toEqual([
            name,
            [],
          ]);
  });
});

describe("what everyone is told of a notice one person has", () => {
  test("stands beside a notice of that person's alone", () => {
    for (const [name, shown] of NOTICES)
      if (shown.everyone !== null)
        expect([name, shown.to]).toEqual([name, "one"]);
  });

  test("[보안] of a personal account it names the person, and neither the service nor its connection", () => {
    const personal = [
      "tool.connect_own",
      "tool.reconnect_own",
      "tool.refused_own",
      "ownAccountSignIn",
    ] as const;
    const lines: SlackPublicLine[] = [
      "confirmationStopped",
      ...personal.map((name) => {
        const line = slackNoticeShown(name).everyone;
        if (line === null) throw new Error(`${name} tells no one else`);
        return line;
      }),
    ];
    for (const locale of LOCALES)
      for (const line of lines) {
        const text = slackPublicLineText(locale, line, {
          name: "<@U0A>",
          server: "Linear",
        });
        expect(text).toContain("<@U0A>");
        expect(text).not.toMatch(/Linear|연결|connect|接続/);
      }
  });

  test("names the service only of the agent's or the workspace's account", () => {
    const naming = Object.entries(SLACK_PUBLIC_LINES.ko)
      .filter(([, text]) => text.includes("{server}"))
      .map(([line]) => line);
    expect(
      NOTICES.filter(([, { everyone }]) => naming.includes(everyone ?? "")).map(
        ([name]) => name,
      ),
    ).toEqual([
      "ownAccountSignInAgent",
      "ownAccountSignInWorkspace",
      "tool.reconnect",
      "tool.unconnected",
      "tool.refused",
    ]);
  });
});

test("a post names its notice, and words that are part of one cannot be it", () => {
  expect(slackNoticeSaid("en", { message: "connect" })).toEqual({
    tells: "connect",
    text: SLACK_NOTICE_MESSAGES.en.connect,
  });
  // @ts-expect-error a part of a card is no notice
  const part: SlackNoticeName = "connectInConsole";
  expect(SLACK_NOTICE_KINDS[part]).toEqual({ kind: "part" } as never);
});
