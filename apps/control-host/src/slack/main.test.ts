import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { slackOutboxPresentation, slackOutboxText } from "@werft-ai/chat-slack";
import { createMemorySlackNoticeSink } from "@werft-ai/chat-slack/testing/slack";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresInstallationConfigStore,
  type Database,
} from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import {
  InstallationConfigUnavailableError,
  SecretKey,
  usesConsoleApp,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  main,
  slackCloseLinks,
  slackOutboxPass,
  slackOutboxPassSettings,
  slackRepositoryViews,
  slackRoleSettings,
  slackRoleStartup,
  slackRoutineStep,
  slackRoutinesThenOutbox,
  slackSessionHandler,
  tellSlackRequester,
} from "./main.ts";

const KEY = randomBytes(32).toString("hex");
const base = {
  DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
  PLATFORM_SECRET_KEY: KEY,
};

function failure(start: () => unknown): string {
  try {
    start();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("slack role startup", () => {
  test("takes the master key and reads no provider key", () => {
    const { secretKey } = slackRoleStartup(base);
    expect(secretKey).toBeInstanceOf(SecretKey);
  });

  test("reads no file catalog setting: a leftover one no longer stops it", () => {
    const { secretKey } = slackRoleStartup({
      ...base,
      PLATFORM_CONFIG_DIR: "/c",
      SESSION_CATALOG_JSON: "{}",
    });
    expect(secretKey).toBeInstanceOf(SecretKey);
  });

  test("a bad master key or setting stops it before any pass", () => {
    expect(
      failure(() => slackRoleStartup({ ...base, PLATFORM_SECRET_KEY: "abc" })),
    ).toContain("PLATFORM_SECRET_KEY");
    expect(
      failure(() => slackRoleStartup({ DATABASE_URL: base.DATABASE_URL })),
    ).toContain("PLATFORM_SECRET_KEY is required");
    expect(
      failure(() =>
        slackRoleStartup({ ...base, SLACK_ROLE_INPUT_HOLD_SEC: "0" }),
      ),
    ).toContain("SLACK_ROLE_INPUT_HOLD_SEC");
    expect(
      failure(() => slackRoleStartup({ PLATFORM_SECRET_KEY: KEY })),
    ).toContain("DATABASE_URL or QUEUE_DATABASE_URL is required");
  });

  // One pass child serves pass after pass, each building a handler: a timer
  // a handler starts outlives its pass and keeps reading a closed pool.
  test("a pass's handler leaves no timer running in the pass child", () => {
    const { secretKey } = slackRoleStartup(base);
    const original = globalThis.setInterval;
    const started: ReturnType<typeof setInterval>[] = [];
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const timer = original(...args);
      started.push(timer);
      return timer;
    }) as typeof setInterval;
    try {
      for (let pass = 0; pass < 3; pass += 1) {
        slackSessionHandler({
          db: {} as Database,
          pool: {
            connect: () => {
              throw new Error("no connection is opened");
            },
          },
          environment: {
            EXECUTION_SLOT_LIMIT: "10",
            SESSION_COST_LIMIT_USD: "25",
            STORAGE_LIMIT_BYTES: "1073741824",
          },
          logger: createLogger({ level: "error", sinks: [] }),
          secretKey,
          leaseMs: 60_000,
          notices: createMemorySlackNoticeSink().sink,
        });
      }
    } finally {
      globalThis.setInterval = original;
      for (const timer of started) clearInterval(timer);
    }
    expect(started.length).toBe(0);
  });

  test("settings default to a 60s lease, batches of 10, half the pass timeout, an hour's hold and a 30s judgment wait", () => {
    expect(slackRoleSettings({})).toEqual({
      batchSize: 10,
      leaseMs: 60_000,
      passBudgetMs: 30_000,
      inputHoldMs: 3_600_000,
      taskReplyWaitMs: 30_000,
    });
    expect(
      slackRoleSettings({ SLACK_ROLE_INPUT_HOLD_SEC: "120" }).inputHoldMs,
    ).toBe(120_000);
  });

  test("a reply of work going on waits SLACK_ROLE_TASK_REPLY_WAIT_SEC for its judgment", () => {
    expect(
      slackRoleSettings({ SLACK_ROLE_TASK_REPLY_WAIT_SEC: "5" })
        .taskReplyWaitMs,
    ).toBe(5_000);
    expect(
      slackRoleSettings({ SLACK_ROLE_TASK_REPLY_WAIT_SEC: "0" })
        .taskReplyWaitMs,
    ).toBe(0);
    expect(() =>
      slackRoleSettings({ SLACK_ROLE_TASK_REPLY_WAIT_SEC: "-1" }),
    ).toThrow("SLACK_ROLE_TASK_REPLY_WAIT_SEC");
  });

  test("the old link closing variable no longer stops the role or decides anything", () => {
    expect(
      slackRoleSettings({ SLACK_ROLE_CLOSE_LINKS: "on" }),
    ).not.toHaveProperty("closeLinks");
  });
});

describe("slackCloseLinks", () => {
  function warnings() {
    const lines: Array<{ message: string; fields?: unknown }> = [];
    return {
      lines,
      warn: (message: string, fields?: unknown) => {
        lines.push({ message, fields });
      },
    };
  }

  test("each pass closes links as the console says", async () => {
    for (const saved of [true, false]) {
      const log = warnings();
      const asked: string[] = [];
      expect(
        await slackCloseLinks(
          {
            get: async (key) => {
              asked.push(key);
              return saved as never;
            },
          },
          log,
        ),
      ).toEqual({ closeLinks: saved, unread: null });
      expect(asked).toEqual(["slack_close_links"]);
      expect(log.lines).toEqual([]);
    }
  });

  test("a blocked setting closes no link this pass, says so naming only the key, and hands the pass its failure", async () => {
    const log = warnings();
    const refused = new InstallationConfigUnavailableError("slack_close_links");
    expect(
      await slackCloseLinks(
        {
          get: async () => {
            throw refused;
          },
        },
        log,
      ),
    ).toEqual({ closeLinks: false, unread: refused });
    expect(log.lines).toEqual([
      {
        message: "Slack link closing skipped: its setting cannot be read",
        fields: {
          error: new InstallationConfigUnavailableError("slack_close_links")
            .message,
          setting: "slack_close_links",
        },
      },
    ]);
  });
});

describe("slackOutboxPassSettings", () => {
  test("a pass closes links only as the console's saved slack_close_links says", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const settings = slackRoleSettings({});
      const pass = () =>
        slackOutboxPassSettings(db, settings, createLogger({ sinks: [] }));
      // Nothing saved: the default closes them.
      expect(await pass()).toEqual({
        batchSize: settings.batchSize,
        leaseMs: settings.leaseMs,
        inputHoldMs: settings.inputHoldMs,
        closeLinks: true,
        unread: null,
      });

      await createPostgresInstallationConfigStore(db).importValue(
        "slack_close_links",
        false,
      );
      expect((await pass()).closeLinks).toBe(false);
    } finally {
      await client.close();
    }
  });

  test("a saved slack_close_links that is blocked closes no link and hands the pass its failure", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_close_links",
        { refused_env: "SLACK_ROLE_CLOSE_LINKS" },
      );
      const blocked = await slackOutboxPassSettings(
        db,
        slackRoleSettings({}),
        createLogger({ sinks: [] }),
      );
      expect(blocked.closeLinks).toBe(false);
      expect(blocked.unread?.message).toBe(
        new InstallationConfigUnavailableError("slack_close_links").message,
      );
    } finally {
      await client.close();
    }
  });
});

describe("slackOutboxPass", () => {
  const idle = {
    enqueued: 0,
    claimed: 0,
    uncertain: 0,
    linksClosed: 0,
  } as never;

  async function run(
    saved: unknown,
    unreadBefore: InstallationConfigUnavailableError | null = null,
  ) {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_close_links",
        saved,
      );
      const drained: boolean[] = [];
      const outcome = await slackOutboxPass(
        db,
        slackRoleSettings({}),
        createLogger({ sinks: [] }),
        async (settings) => {
          drained.push(settings.closeLinks);
          return idle;
        },
        unreadBefore,
      ).then(
        () => "ended" as const,
        (error: unknown) => error,
      );
      return { drained, outcome };
    } finally {
      await client.close();
    }
  }

  test("a saved slack_close_links that is blocked still drains the outbox, closes no link, then fails the pass", async () => {
    const { drained, outcome } = await run({
      refused_env: "SLACK_ROLE_CLOSE_LINKS",
    });
    expect(drained).toEqual([false]);
    expect(outcome).toBeInstanceOf(InstallationConfigUnavailableError);
  });

  test("a readable slack_close_links ends the pass", async () => {
    const { drained, outcome } = await run(true);
    expect(drained).toEqual([true]);
    expect(outcome).toBe("ended");
  });

  test("a setting an earlier step could not read still drains the outbox, then fails the pass", async () => {
    const before = new InstallationConfigUnavailableError(
      "session_cost_limit_usd",
    );
    const { drained, outcome } = await run(true, before);
    expect(drained).toEqual([true]);
    expect(outcome).toBe(before);
  });
});

describe("slackRoutineStep", () => {
  const step = async (run: () => Promise<never>) => {
    const warned: string[] = [];
    const logger = {
      info: () => {},
      warn: (message: string) => {
        warned.push(message);
      },
    };
    return { unread: await slackRoutineStep(run, logger), warned };
  };

  test("a setting the routines could not read is handed back for the pass to fail on, and logged", async () => {
    const unread = new InstallationConfigUnavailableError(
      "session_cost_limit_usd",
    );
    expect(
      await step(async () => {
        throw unread;
      }),
    ).toEqual({ unread, warned: ["Slack routine runs pass failed"] });
  });

  test("any other failure of the routines is logged and leaves the pass its outbox", async () => {
    expect(
      await step(async () => {
        throw new Error("the database went away");
      }),
    ).toEqual({ unread: null, warned: ["Slack routine runs pass failed"] });
  });

  test("routines that ran hand back nothing", async () => {
    expect(
      await step(
        async () =>
          ({ opened: 1, skipped: 0, started: 1, ended: 0, failed: 0 }) as never,
      ),
    ).toEqual({ unread: null, warned: [] });
  });
});

describe("slackRoutinesThenOutbox", () => {
  async function run(saved: unknown, routinesUnread: Error) {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_close_links",
        saved,
      );
      const drained: boolean[] = [];
      const outcome = await slackRoutinesThenOutbox(
        db,
        slackRoleSettings({}),
        createLogger({ sinks: [] }),
        async () => {
          throw routinesUnread;
        },
        async (settings) => {
          drained.push(settings.closeLinks);
          return {
            enqueued: 0,
            claimed: 0,
            uncertain: 0,
            linksClosed: 0,
          } as never;
        },
      ).then(
        () => "ended" as const,
        (error: unknown) => error,
      );
      return { drained, outcome };
    } finally {
      await client.close();
    }
  }

  test("V9: a setting the routines could not read still drains the outbox, then fails the pass on it", async () => {
    const unread = new InstallationConfigUnavailableError(
      "session_cost_limit_usd",
    );
    expect(await run(true, unread)).toEqual({
      drained: [true],
      outcome: unread,
    });
  });

  test("any other failure of the routines drains the outbox and ends the pass", async () => {
    expect(await run(true, new Error("the database went away"))).toEqual({
      drained: [true],
      outcome: "ended",
    });
  });

  test("V7b: with a setting each step could not read, the pass fails on the outbox's", async () => {
    const { drained, outcome } = await run(
      { refused_env: "SLACK_ROLE_CLOSE_LINKS" },
      new InstallationConfigUnavailableError("session_cost_limit_usd"),
    );
    expect(drained).toEqual([false]);
    expect(outcome).toBeInstanceOf(InstallationConfigUnavailableError);
    expect((outcome as InstallationConfigUnavailableError).key).toBe(
      "slack_close_links",
    );
  });
});

describe("a Slack pass without its database", () => {
  test("one that refuses the connection fails the pass", async () => {
    // No server listens on port 1, so every connection is refused at once.
    await expect(main(base)).rejects.toThrow();
  });
});

describe("slackRepositoryViews", () => {
  test("a console App repository keeps its github_app mark without credentials", () => {
    const views = slackRepositoryViews(
      [
        {
          id: "web",
          github_repository_id: null,
          owner: "acme",
          name: "web",
          url: "https://github.com/acme/web.git",
          branch: "main",
          source: "console",
          version: 1,
          created_at: "2026-11-01T00:00:00.000Z",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
      ],
      {},
    );
    const web = views.web;
    if (web === undefined) throw new Error("web missing");
    expect("auth" in web).toBe(false);
    expect(usesConsoleApp(web)).toBe(true);
  });
});

describe("tellSlackRequester", () => {
  test("a task refusal told straight is the grey line an outbox notice of the same words is", async () => {
    const posted: unknown[] = [];
    const link_url = "https://console.example/settings/linked-accounts";
    const told = await tellSlackRequester(
      {
        logger: { warn: () => {} },
        botToken: async () => "bot",
        outbox: { readerLocale: async () => "en" },
        slack: {
          postEphemeral: async (_token, input) => {
            posted.push(input);
            return {
              httpStatus: 200,
              retryAfterHeader: null,
              body: { ok: true },
            };
          },
        },
      },
      {
        turnId: 1 as never,
        workspaceId: "ws-1",
        subject: { slackUserId: "U0ASKER" } as never,
        thread: {
          appId: "app-1",
          teamId: "T0TEAM",
          channelId: "C0ROOM1",
          threadTs: "100.000100",
        },
      },
      { message: "taskConnect", link_url },
    );
    expect(told).toBe(true);
    const body = {
      text: SLACK_NOTICE_MESSAGES.en.taskConnect,
      locale: "en" as const,
      link_url,
    };
    const notice = slackOutboxPresentation({ kind: "notice", body });
    if (notice.kind !== "blocks") throw new Error("no grey line");
    expect(notice.blocks).toEqual([
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `ℹ️ Werft notice · ${slackOutboxText(body)}`,
            verbatim: true,
          },
        ],
      },
    ]);
    expect(posted).toEqual([
      {
        channelId: "C0ROOM1",
        userId: "U0ASKER",
        threadTs: "100.000100",
        text: slackOutboxText(body),
        blocks: notice.blocks,
      },
    ]);
  });
});
