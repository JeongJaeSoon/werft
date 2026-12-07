import { describe, expect, test } from "bun:test";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { dmOffHandling, lineOnceADay } from "./slack-thread-day-lines.ts";

describe("dmOffHandling", () => {
  test("every DM mode and writer: only off stops the DM, and only someone from another organization hears nothing", () => {
    const seen = (["on", "off", null] as const).flatMap((dmMode) =>
      (["member", "guest", "external"] as const).map((userKind) => [
        dmMode,
        userKind,
        dmOffHandling({ dmMode, userKind }),
      ]),
    );
    expect(seen).toEqual([
      ["on", "member", "as_before"],
      ["on", "guest", "as_before"],
      ["on", "external", "as_before"],
      ["off", "member", "tell"],
      ["off", "guest", "tell"],
      ["off", "external", "silent"],
      [null, "member", "as_before"],
      [null, "guest", "as_before"],
      [null, "external", "as_before"],
    ]);
  });
});

describe("lineOnceADay", () => {
  const recorded = () => {
    const calls: { to: string; notice: unknown }[] = [];
    const sink: SlackNoticeSink = {
      async record(notice) {
        calls.push({ to: "record", notice });
      },
      async recordInThread(notice) {
        calls.push({ to: "recordInThread", notice });
      },
    } as SlackNoticeSink;
    return { calls, sink };
  };
  const line = {
    workspaceId: "w1",
    agentId: "a1",
    installationId: "i1",
    slackAppId: "s1",
    teamId: "T1",
    channelId: "D1",
    threadTs: "1700000000.000100",
    slackUserId: "U1",
    ts: "1700000000.000100",
    message: "dmOff" as const,
  };

  test("a thread line in the writer's language, keyed by the post's UTC day", async () => {
    const { calls, sink } = recorded();
    await lineOnceADay(sink, { ...line, inReaderLocale: true });
    expect(calls).toEqual([
      {
        to: "recordInThread",
        notice: {
          workspaceId: "w1",
          agentId: "a1",
          installationId: "i1",
          slackAppId: "s1",
          teamId: "T1",
          channelId: "D1",
          threadTs: "1700000000.000100",
          onceKey: "i1:D1:U1:dmOff:2023-11-14",
          sessionId: null,
          sessionLinkId: null,
          notice: { message: "dmOff" },
          readerSlackUserId: "U1",
        },
      },
    ]);
  });

  test("a line to the writer alone carries its reason and link", async () => {
    const { calls, sink } = recorded();
    await lineOnceADay(sink, {
      ...line,
      ts: "1700006400.000000",
      alone: { reason: "why", linkUrl: "https://example.test/x" },
    });
    expect(calls).toEqual([
      {
        to: "record",
        notice: {
          workspaceId: "w1",
          agentId: "a1",
          installationId: "i1",
          slackAppId: "s1",
          teamId: "T1",
          channelId: "D1",
          threadTs: "1700000000.000100",
          onceKey: "i1:D1:U1:dmOff:2023-11-15",
          slackUserId: "U1",
          reason: "why",
          notice: { message: "dmOff", link_url: "https://example.test/x" },
        },
      },
    ]);
  });
});
