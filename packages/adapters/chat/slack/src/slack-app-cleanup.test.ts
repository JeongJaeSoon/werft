import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor, SessionServiceError } from "@werft-ai/platform";
import { createSlackAppCleanups } from "./slack-app-cleanup.ts";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";
import { createSlackConfigTokens } from "./slack-config-token.ts";
import {
  createFakeSlackConfigApi,
  createMemoryConfigTokenStore,
  createMemorySecretStore,
  createMemorySlackAppStore,
  fakeSlackValue,
} from "./testing/slack-fakes.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const MINUTE = 60_000;
const LEASE = 5 * MINUTE;

/** An app made and installed through the stores, and what a restart keeps. */
async function setup() {
  let clock = new Date("2026-10-23T00:00:00.000Z");
  const now = () => clock;
  const secrets = createMemorySecretStore();
  const slack = createFakeSlackConfigApi({ now });
  const apps = createMemorySlackAppStore({
    secrets,
    now,
    agents: new Map([
      [
        AGENT,
        {
          id: AGENT,
          workspaceId: WORKSPACE,
          name: "Translator",
          slug: "translator",
          role: "Translates",
          active: true,
        },
      ],
    ]),
  });
  const tokens = createSlackConfigTokens({
    store: createMemoryConfigTokenStore(secrets).store,
    api: slack.api,
    now,
  });
  await tokens.register(WORKSPACE, slack.issueRefresh(), {
    principal: callerFor(
      {
        kind: "user",
        id: crypto.randomUUID(),
        workspace_id: WORKSPACE,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    ),
    receiptId: crypto.randomUUID(),
  });
  const cleanups = createSlackAppCleanups({
    store: apps.store,
    tokens,
    api: slack.api,
  });
  const make = async () => {
    const begun = await apps.store.beginAgentApp({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      actor: null,
      redirectUrl: "https://console.example/cb",
      newId: crypto.randomUUID(),
      staleBefore: new Date(0),
      replaceUncertain: false,
    });
    if (begun.outcome !== "begun") throw new Error(begun.outcome);
    const slackAppId = begun.app.id;
    await tokens.withToken(WORKSPACE, async (token, tokenUserId) =>
      apps.store.finishCreate({
        workspaceId: WORKSPACE,
        slackAppId,
        created: await slack.api.createApp(token, {} as never),
        tokenUserId,
        tokenTeamId: null,
      }),
    );
    await apps.store.storeBotToken({
      workspaceId: WORKSPACE,
      slackAppId,
      botToken: fakeSlackValue("xoxb"),
      scopes: [],
      actor: null,
    });
    return slackAppId;
  };
  const remove = async (slackAppId: string) => {
    const deleted = await apps.store.deleteApp({
      workspaceId: WORKSPACE,
      slackAppId,
      actor: null,
    });
    if (deleted.outcome !== "deleted") throw new Error(deleted.outcome);
    return deleted;
  };
  return {
    slack,
    apps,
    cleanups,
    make,
    remove,
    drain: () => cleanups.drain({ limit: 10, deadline: Infinity }),
    botTokens: () =>
      [...secrets.values.keys()].filter((key) =>
        key.includes("slack_bot_token"),
      ).length,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

describe("a cleanup whose process died", () => {
  // Each stops the first try after one more of its steps.
  const steps: [
    string,
    (it: Setup, deleted: Awaited<ReturnType<Setup["remove"]>>) => unknown,
  ][] = [
    ["before it asked Slack anything", () => {}],
    [
      "after it revoked the bot token",
      ({ slack }) => {
        slack.state.next.revoke = () =>
          Promise.reject(
            new SlackApiError("auth.revoke", "token_revoked", true),
          );
      },
    ],
    [
      "after it deleted the app, before it wrote so",
      ({ slack }) => {
        slack.state.apps.clear();
        slack.state.next.revoke = () =>
          Promise.reject(
            new SlackApiError("auth.revoke", "account_inactive", true),
          );
      },
    ],
  ];
  test.each(steps)(
    "%s is finished by the next one, once its lease is over",
    async (_name, die) => {
      const it = await setup();
      const id = await it.make();
      await die(it, await it.remove(id));
      it.advance(LEASE - 1);
      expect(await it.drain()).toBe(0);
      expect(it.botTokens()).toBe(1);
      it.advance(1);
      expect(await it.drain()).toBe(1);
      expect([...it.slack.state.apps.keys()]).toEqual([]);
      expect(it.botTokens()).toBe(0);
      expect(it.apps.cleanups.size).toBe(0);
      expect([...it.apps.deleteReceipts.values()]).toMatchObject([
        { outcome: "done", failed_steps: [] },
      ]);
    },
  );

  test("a try that outlived its lease does not undo what the next one came to", async () => {
    const it = await setup();
    const first = await it.remove(await it.make());
    it.advance(LEASE);
    it.slack.api.deleteApp = () =>
      Promise.reject(
        new SlackApiError("apps.manifest.delete", "no_permission", true),
      );
    await it.drain();
    expect([...it.apps.cleanups.values()]).toMatchObject([{ nextAt: null }]);
    it.slack.api.deleteApp = async () => {};
    await it.cleanups.run(first);
    expect([...it.apps.cleanups.values()]).toMatchObject([{ nextAt: null }]);
  });
});

test("an app made for the agent since is never the one taken out of Slack", async () => {
  const it = await setup();
  await it.remove(await it.make());
  await it.make();
  it.advance(LEASE);
  await it.drain();
  expect([...it.slack.state.apps.keys()]).toEqual(["A0FAKE2"]);
  expect(it.botTokens()).toBe(1);
});

describe("a cleanup Slack does not let finish", () => {
  test("is tried again after a minute, five, thirty and two hours, then waits for an owner", async () => {
    const it = await setup();
    const lost = new SlackApiError("apps.manifest.delete", "timeout", false);
    it.slack.api.deleteApp = () => Promise.reject(lost);
    const waits = () => it.apps.store.listLeftInSlack(WORKSPACE);
    const first = await it.cleanups.run(await it.remove(await it.make()));
    expect(first).toMatchObject({ outcome: "failed", retrying: true });
    for (const minutes of [1, 5, 30, 120]) {
      expect(await waits()).toEqual([]);
      it.advance(minutes * MINUTE - 1);
      expect(await it.drain()).toBe(0);
      it.advance(1);
      expect(await it.drain()).toBe(1);
    }
    expect(await waits()).toHaveLength(1);
    it.advance(30 * 24 * 60 * MINUTE);
    expect(await it.drain()).toBe(0);
    expect([...it.apps.deleteReceipts.values()]).toMatchObject([
      {
        outcome: "failed",
        failed_steps: ["apps.manifest.delete"],
        retrying: false,
      },
    ]);
  });

  test.each([
    ["no_permission", true, false],
    ["fatal_error", true, true],
    ["ratelimited", new SlackRateLimitedError("apps.manifest.delete", 1), true],
  ] as const)(
    "%s to the delete: goes on by itself only when asking again can help",
    async (code, error, retrying) => {
      const it = await setup();
      it.slack.api.deleteApp = () =>
        Promise.reject(
          error === true
            ? new SlackApiError("apps.manifest.delete", code, true)
            : error,
        );
      expect(
        await it.cleanups.run(await it.remove(await it.make())),
      ).toMatchObject({ outcome: "failed", retrying });
    },
  );

  test.each([
    ["CONFIG_TOKEN_INVALID", false],
    ["BACKEND_UNAVAILABLE", true],
  ] as const)(
    "a config token that answers %s: waits for an owner only when one has to replace it",
    async (code, retrying) => {
      const it = await setup();
      it.slack.api.deleteApp = () =>
        Promise.reject(new SessionServiceError(code, "no token"));
      expect(
        await it.cleanups.run(await it.remove(await it.make())),
      ).toMatchObject({ outcome: "failed", retrying });
    },
  );

  /** Slack refuses the delete and does not answer the revoke; what was asked. */
  const refusedDelete = async () => {
    const it = await setup();
    const asked: string[] = [];
    const answers = { revoke: false };
    it.slack.api.revokeBotToken = async () => {
      asked.push("revoke");
      if (!answers.revoke) {
        throw new SlackApiError("auth.revoke", "timeout", false);
      }
    };
    it.slack.api.deleteApp = async () => {
      asked.push("delete");
      throw new SlackApiError("apps.manifest.delete", "no_permission", true);
    };
    const first = await it.cleanups.run(await it.remove(await it.make()));
    return { it, asked, answers, first };
  };

  test("a refused delete whose revoke got no answer: the revoke alone is tried again, until Slack takes it and the token is dropped", async () => {
    const { it, asked, answers, first } = await refusedDelete();
    expect(first).toMatchObject({
      failed_steps: ["auth.revoke", "apps.manifest.delete"],
      retrying: true,
    });
    it.advance(MINUTE);
    await it.drain();
    expect(it.botTokens()).toBe(1);
    answers.revoke = true;
    it.advance(5 * MINUTE);
    await it.drain();
    expect(asked).toEqual(["revoke", "delete", "revoke", "revoke"]);
    expect(it.botTokens()).toBe(0);
    // The app is still there, for an owner to delete.
    expect(await it.apps.store.listLeftInSlack(WORKSPACE)).toHaveLength(1);
    expect([...it.apps.deleteReceipts.values()]).toMatchObject([
      {
        outcome: "failed",
        failed_steps: ["apps.manifest.delete"],
        retrying: false,
      },
    ]);
  });

  test("a revoke never answered is tried as often as a delete is, and then an owner is told the token may still work; their check asks for both again", async () => {
    const { it, asked, answers } = await refusedDelete();
    for (const minutes of [1, 5, 30, 120]) {
      it.advance(minutes * MINUTE - 1);
      expect(await it.drain()).toBe(0);
      it.advance(1);
      expect(await it.drain()).toBe(1);
    }
    it.advance(30 * 24 * 60 * MINUTE);
    expect(await it.drain()).toBe(0);
    expect(it.botTokens()).toBe(1);
    const [told] = it.apps.deleteReceipts.values();
    expect(told).toMatchObject({
      failed_steps: ["auth.revoke", "apps.manifest.delete"],
      retrying: false,
    });
    expect(told?.message).toContain("token may still work");
    const [left] = await it.apps.store.listLeftInSlack(WORKSPACE);
    asked.length = 0;
    answers.revoke = true;
    const begun = await it.apps.store.recheckCleanup({
      workspaceId: WORKSPACE,
      slackAppId: left?.app.id ?? "",
      actor: null,
    });
    if (begun.outcome !== "begun") throw new Error(begun.outcome);
    await it.cleanups.run(begun.tried, { asked: true });
    expect(asked).toEqual(["revoke", "delete"]);
    expect(it.botTokens()).toBe(0);
  });

  test("no try logs the bot token", async () => {
    const it = await setup();
    const logged: unknown[] = [];
    const secret = fakeSlackValue("xoxb");
    const cleanups = createSlackAppCleanups({
      store: it.apps.store,
      tokens: {
        withToken: () =>
          Promise.reject(new SessionServiceError("CONFIG_TOKEN_INVALID", "no")),
      } as unknown as Parameters<typeof createSlackAppCleanups>[0]["tokens"],
      api: {
        ...it.slack.api,
        revokeBotToken: () =>
          Promise.reject(new SlackApiError("auth.revoke", "timeout", false)),
      },
      logger: { warn: (...line) => void logged.push(line) },
    });
    const tried = await it.remove(await it.make());
    await cleanups.run({ ...tried, botToken: secret });
    expect(logged).toHaveLength(2);
    expect(JSON.stringify(logged)).not.toContain(secret);
  });

  test("a revoke that got no answer keeps the token for the next try, and no longer", async () => {
    const it = await setup();
    it.slack.state.next.revoke = () =>
      Promise.reject(new SlackApiError("auth.revoke", "timeout", false));
    await it.cleanups.run(await it.remove(await it.make()));
    expect(it.botTokens()).toBe(1);
    it.advance(MINUTE);
    await it.drain();
    expect(it.botTokens()).toBe(0);
    expect(it.apps.cleanups.size).toBe(0);
  });
});
