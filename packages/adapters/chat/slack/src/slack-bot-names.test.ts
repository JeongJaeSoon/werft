import { describe, expect, test } from "bun:test";
import {
  createSlackBotNames,
  SLACK_BOT_NAME_RETRY_MS,
  SLACK_BOT_NAME_TTL_MS,
} from "./slack-bot-names.ts";
import { SlackApiError, type SlackWorkspaceBot } from "./slack-config-api.ts";

const NAME = "deploy-watch";
const bot = (name: string): SlackWorkspaceBot => ({
  id: "U0BOT",
  teamId: "T0TEAM",
  name,
  deleted: false,
});

function setup(
  answers: (() => Promise<SlackWorkspaceBot | null>)[],
  installed = true,
) {
  let clock = 1_000;
  let calls = 0;
  const logs: unknown[] = [];
  const names = createSlackBotNames({
    apps: {
      findForAgent: async () => (installed ? { id: "app-row" } : null) as never,
    },
    secrets: { get: async () => crypto.randomUUID() },
    slack: {
      findBot: async () => {
        const answer = answers[Math.min(calls, answers.length - 1)];
        calls += 1;
        if (!answer) throw new Error("not asked for");
        return answer();
      },
    },
    logger: { warn: (...args) => logs.push(args) },
    now: () => clock,
    waitMs: 10,
  });
  return {
    ask: (userId = "U0BOT", agentId = "agent", workspaceId = "workspace") =>
      names.botName({ workspaceId, agentId, userId }),
    calls: () => calls,
    logs,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const failing = async () => {
  throw new SlackApiError("users.info", "missing_scope", true);
};

describe("createSlackBotNames", () => {
  test("asks Slack once for a name and keeps it, each bot apart", async () => {
    const s = setup([async () => bot(NAME)]);
    expect(await Promise.all([s.ask(), s.ask()])).toEqual([NAME, NAME]);
    s.tick(SLACK_BOT_NAME_TTL_MS - 1);
    expect(await s.ask()).toBe(NAME);
    expect(s.calls()).toBe(1);
    await s.ask("U0OTHER");
    expect(s.calls()).toBe(2);
  });

  test("a name read for one agent or workspace answers no other", async () => {
    const s = setup([
      async () => bot(NAME),
      async () => bot("other-agent"),
      async () => bot("other-workspace"),
    ]);
    expect(await s.ask()).toBe(NAME);
    expect(await s.ask("U0BOT", "agent-2")).toBe("other-agent");
    expect(await s.ask("U0BOT", "agent", "workspace-2")).toBe(
      "other-workspace",
    );
  });

  test("a name past its time is still answered at once, and the new one is there next", async () => {
    let release = (_: SlackWorkspaceBot) => {};
    const s = setup([
      async () => bot(NAME),
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    ]);
    await s.ask();
    s.tick(SLACK_BOT_NAME_TTL_MS);
    expect(await s.ask()).toBe(NAME);
    await Bun.sleep(0);
    release(bot("renamed"));
    await Bun.sleep(0);
    expect(await s.ask()).toBe("renamed");
    expect(s.calls()).toBe(2);
  });

  test("a slow answer does not hold the page: no name now, the name on the next read", async () => {
    let release = (_: SlackWorkspaceBot) => {};
    const s = setup([
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    ]);
    expect(await s.ask()).toBeNull();
    release(bot(NAME));
    await Bun.sleep(0);
    expect(await s.ask()).toBe(NAME);
    expect(s.calls()).toBe(1);
  });

  test("a refusal reads as no name, is not asked again at once, and logs no name", async () => {
    const s = setup([failing, async () => bot(NAME)]);
    expect(await s.ask()).toBeNull();
    s.tick(SLACK_BOT_NAME_RETRY_MS - 1);
    expect(await s.ask()).toBeNull();
    expect(s.calls()).toBe(1);
    expect(JSON.stringify(s.logs)).toContain("missing_scope");
    s.tick(1);
    expect(await s.ask()).toBe(NAME);
    expect(s.logs).toHaveLength(1);
    expect(JSON.stringify(s.logs)).not.toContain(NAME);
  });

  test("a failed read keeps the name read before", async () => {
    const s = setup([async () => bot(NAME), failing]);
    await s.ask();
    s.tick(SLACK_BOT_NAME_TTL_MS);
    await s.ask();
    await Bun.sleep(0);
    expect(await s.ask()).toBe(NAME);
    expect(s.calls()).toBe(2);
  });

  test("an account that is no bot, and an agent with no app, have no name", async () => {
    expect(await setup([async () => null]).ask()).toBeNull();
    const none = setup([async () => bot(NAME)], false);
    expect(await none.ask()).toBeNull();
    expect(none.calls()).toBe(0);
  });
});
