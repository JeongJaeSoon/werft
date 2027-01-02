import { describe, expect, test } from "bun:test";
import { slackLineWordings } from "../notices/slack-lines.ts";
import {
  SLACK_NOTICE_NAMES,
  SLACK_NOTICE_SIGNS,
  type SlackNoticeName,
  slackNoticeSaid,
  slackNoticeShown,
} from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

const LOCALES = ["ko", "en", "ja"] as const;
const NOTICES = SLACK_NOTICE_NAMES.map(
  (name) => [name, slackNoticeShown(name)] as const,
);
const textsOf = (name: SlackNoticeName) =>
  slackLineWordings(name).flatMap((words) => LOCALES.map((l) => words[l]));

describe("the standard of a notice", () => {
  test("a person's turn is a message, one kept to a person or going on is a grey line that goes, and the rest stay in grey", () => {
    expect(slackNoticeShown("workerGone")).toMatchObject({
      kind: "turn",
      sign: "stopped",
      to: "everyone",
      look: "message",
      later: "result",
      everyone: null,
    });
    // Put up by an earlier version, and still to come down.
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

  test("words hold no sign of their own: the notice's is put before them", () => {
    const signs = Object.values(SLACK_NOTICE_SIGNS);
    for (const [name] of NOTICES)
      for (const text of textsOf(name))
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
      NOTICES.filter(([, { kind, to }]) => kind === "turn" && to === "one")
        .map(([name]) => name)
        .sort(),
    ).toEqual([
      "account.ask",
      "account.connect",
      "account.hold",
      "addressAsk",
      "emoji.pick",
      "tool.connect_own",
      "tool.reconnect",
      "tool.reconnect_own",
      "tool.unconnected",
    ]);
  });

  test("a reply that was not delivered is asked for again in the thread, where it calls its writer", () => {
    expect(slackNoticeShown("replyUndelivered")).toMatchObject({
      to: "everyone",
      look: "message",
    });
  });
});

describe("what everyone is told of a notice one person has", () => {
  test("[보안] of a personal account it names the person, and neither the service nor its connection", () => {
    const personal = [
      "tool.connect_own",
      "tool.reconnect_own",
      "tool.refused_own",
      "ownAccountSignIn",
    ] as const;
    for (const name of personal) {
      const line = slackNoticeShown(name).everyone;
      if (line === null) throw new Error(`${name} tells no one else`);
      for (const text of textsOf(line)) {
        expect(text).toContain("{name}");
        expect(text).not.toMatch(/\{server\}|연결|connect|接続|連携/);
      }
    }
  });

  test("[보안] names the service only of the agent's or the workspace's account", () => {
    expect(
      NOTICES.filter(
        ([, { everyone }]) =>
          everyone !== null &&
          textsOf(everyone).some((text) => text.includes("{server}")),
      )
        .map(([name]) => name)
        .sort(),
    ).toEqual([
      "ownAccountSignInAgent",
      "ownAccountSignInWorkspace",
      "tool.reconnect",
      "tool.refused",
      "tool.unconnected",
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
  expect(() => slackNoticeShown(part)).toThrow();
});
