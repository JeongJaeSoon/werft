import { describe, expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import * as settings from "../testing/settings.ts";
import {
  BOT_USER,
  CHANNEL,
  MEMBER,
  slackAgentStage,
} from "./test-support/agent-stage.ts";

// A person's Slack DM to an agent someone stopped, taken by the Slack role's
// own handler over the real stores: who is told so, how often, and in what
// words.

const DAY_S = 86_400;
const LINES = SLACK_NOTICE_MESSAGES.en;
const { slack, client, agentInSlack } = slackAgentStage(settings);

/** A DM at `second` of 1970, in a thread of its own. */
const dm = (second: number, extra: Record<string, unknown> = {}) => ({
  type: "message",
  channel: `D0${String(extra.user ?? MEMBER)}`,
  channel_type: "im",
  user: MEMBER,
  ts: `${second}.000100`,
  text: "what changed this week",
  ...extra,
});
const mention = (second: number) => ({
  type: "app_mention",
  channel: CHANNEL,
  user: MEMBER,
  ts: `${second}.000100`,
  text: `<@${BOT_USER}> what changed this week`,
});
const toldAt = (second: number, text: string) => ({
  to: null,
  thread: `${second}.000100`,
  text,
});

describe("a Slack DM to a stopped agent", () => {
  test("gets the line a channel's mention gets, once a day, and no turn", async () => {
    const a = await agentInSlack();
    await a.stop();
    await a.takes(dm(100), dm(200), dm(DAY_S + 100), mention(300));
    expect(await a.sent()).toEqual([
      toldAt(100, LINES.agentInactive),
      toldAt(DAY_S + 100, LINES.agentInactive),
      toldAt(300, LINES.agentInactive),
    ]);
    expect(await a.turns()).toBe(0);
  });

  test("once it is back on, what was written before is not answered; stopped again the same day, it is told again once", async () => {
    const a = await agentInSlack();
    await a.stop();
    await a.takes(dm(100));
    await a.turnOn();
    await a.takes();
    expect(await a.turns()).toBe(0);
    await a.takes(dm(200));
    expect(await a.turns()).toBe(1);
    await a.stop();
    await a.takes(dm(300), dm(400));
    expect(
      (await a.sent()).filter(({ text }) => text === LINES.agentInactive),
    ).toEqual([
      toldAt(100, LINES.agentInactive),
      toldAt(300, LINES.agentInactive),
    ]);
    expect(await a.turns()).toBe(1);
  });

  test("from each of two people is told to each", async () => {
    const a = await agentInSlack();
    await a.stop();
    await client().query(
      "UPDATE linked_accounts SET external_user_id = 'U0SECOND'",
    );
    await a.takes(dm(100, { user: "U0SECOND" }));
    await client().query("UPDATE linked_accounts SET external_user_id = $1", [
      MEMBER,
    ]);
    await a.takes(dm(200));
    expect(await a.sent()).toEqual([
      toldAt(100, LINES.agentInactive),
      toldAt(200, LINES.agentInactive),
    ]);
  });

  type Agent = Awaited<ReturnType<typeof agentInSlack>>;
  const OUTSIDERS: [string, string, (a: Agent) => unknown][] = [
    ["an account linked to no one", "U0STRANGER", () => {}],
    ["a member who may not use it", MEMBER, (a) => a.narrow()],
    [
      "someone of another organization",
      "U0ELSEWHERE",
      () => slack.users.set("U0ELSEWHERE", { teamId: "T0ELSEWHERE" }),
    ],
    [
      "a guest",
      "U0GUEST",
      () => slack.users.set("U0GUEST", { isRestricted: true }),
    ],
  ];
  const STOPS: [string, (a: Agent) => Promise<void>, string][] = [
    ["agent", (a) => a.stop(), LINES.agentInactive],
    ["workspace", (a) => a.stopWorkspace(), LINES.workspaceStopped],
  ];
  test.each(
    STOPS.flatMap(([what, stop, line]) =>
      OUTSIDERS.map(
        ([who, user, prepare]) =>
          [who, what, user, prepare, stop, line] as const,
      ),
    ),
  )(
    "from %s gets the same while the %s is stopped",
    async (_who, _what, user, prepare, stop, line) => {
      const a = await agentInSlack();
      await prepare(a);
      const writes = (second: number) => [
        dm(second, { user }),
        dm(second + 1, { user, text: "!help" }),
        dm(second + 2, { user, text: "!status" }),
      ];
      await a.takes(...writes(100));
      const on = await a.sent();
      expect(on.length).toBeGreaterThan(0);
      await stop(a);
      await client().query("TRUNCATE slack_outbox CASCADE");
      await a.takes(...writes(200));
      const stopped = await a.sent();
      expect(stopped.map(({ to, text }) => ({ to, text }))).toEqual(
        on.map(({ to, text }) => ({ to, text })),
      );
      expect(JSON.stringify(stopped)).not.toContain(line);
      expect(await a.turns()).toBe(0);
    },
  );

  test("of an emergency-stopped workspace gets the line its channels get, once a day", async () => {
    const a = await agentInSlack();
    await a.stopWorkspace();
    await a.takes(dm(100), dm(200), mention(300));
    expect(await a.sent()).toEqual([
      toldAt(100, LINES.workspaceStopped),
      toldAt(300, LINES.workspaceStopped),
    ]);
    expect(await a.turns()).toBe(0);
  });
});
