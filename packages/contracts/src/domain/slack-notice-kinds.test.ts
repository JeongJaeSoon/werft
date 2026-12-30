import { describe, expect, test } from "bun:test";
import {
  SLACK_NOTICE_KINDS,
  SLACK_NOTICE_SIGNS,
  type SlackNoticeName,
  slackNoticeMayFallToThread,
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

describe("the exceptions decided one by one", () => {
  // Its readers may be another organization's: a line for everyone there would
  // tell them of the work the channel no longer shows. Nothing failed, so it
  // is a note.
  test("[보안] work that left a channel now shared is told to whoever asked for it, and the thread hears nothing", () => {
    expect(slackNoticeShown("taskChannelShared")).toMatchObject({
      kind: "own",
      sign: "note",
      to: "one",
      everyone: null,
    });
  });

  // What Slack shows one person alone is gone once they open it again, and
  // calls no one back. A notice that waits for its person joins these only
  // with a direct message of it (`surfaceDmRow`); until then the thread has it.
  test("of what waits for one person, these alone are kept out of the thread", () => {
    expect(
      NOTICES.filter(([, { kind, to }]) => kind === "turn" && to === "one").map(
        ([name]) => name,
      ),
    ).toEqual([
      "tool.reconnect_own",
      "tool.connect_own",
      "tool.reconnect",
      "tool.unconnected",
      "account.ask",
      "account.connect",
      "account.hold",
      "emoji.pick",
      "hideAsk",
      "addressAsk",
    ]);
  });

  test("a reply that was not delivered is asked for again in the thread, where it calls its writer", () => {
    expect(slackNoticeShown("replyUndelivered")).toMatchObject({
      to: "everyone",
      look: "message",
    });
  });

  // Slack did not say who wrote, so a direct message may reach no one either:
  // the thread is the one place left to say it. Every other notice of one
  // person's stays unseen by the rest.
  test("[보안] of the notices one person has, only that the writer is not known may be said in the thread, naming no one and no work", () => {
    expect(
      NOTICES.filter(
        ([name, { to }]) =>
          to !== "everyone" &&
          slackNoticeMayFallToThread(name as SlackNoticeName),
      ).map(([name]) => name),
    ).toEqual(["authorUnconfirmed"]);
    for (const locale of LOCALES)
      expect(SLACK_NOTICE_MESSAGES[locale].authorUnconfirmed).not.toMatch(
        /[{<]/,
      );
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
