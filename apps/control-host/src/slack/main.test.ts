import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  SLACK_WERFT_ICON_URL,
  slackOutboxPresentation,
  slackOutboxText,
} from "@werft-ai/chat-slack";
import { createMemorySlackNoticeSink } from "@werft-ai/chat-slack/testing/slack";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresInstallationConfigStore,
  type Database,
} from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import {
  InstallationConfigUnavailableError,
  SecretKey,
  usesConsoleApp,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { installationConfigOf } from "../wiring/installation-config.ts";
import type { SlackOutboundDeps } from "../wiring/slack-worker.ts";
import {
  main,
  slackCloseLinks,
  slackInboxPassSettings,
  slackOutboundDeps,
  slackOutboxPass,
  slackOutboxPassSettings,
  slackRepositoryViews,
  slackRoleSettings,
  slackRoleStartup,
  slackRoutineStep,
  slackRoutinesThenOutbox,
  slackSend,
  slackSessionHandler,
  slackWaitMs,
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

  test("settings are a 60s lease, batches of 10 and half the pass timeout", () => {
    expect(slackRoleSettings()).toEqual({
      batchSize: 10,
      leaseMs: 60_000,
      passBudgetMs: 30_000,
    });
  });

  test("the old wait variables no longer stop the role, whatever they hold", () => {
    for (const env of [
      { SLACK_ROLE_INPUT_HOLD_SEC: "0" },
      { SLACK_ROLE_TASK_REPLY_WAIT_SEC: "-1" },
      { SLACK_ROLE_INPUT_HOLD_SEC: "soon", SLACK_ROLE_CLOSE_LINKS: "on" },
    ]) {
      expect(slackRoleStartup({ ...base, ...env }).secretKey).toBeInstanceOf(
        SecretKey,
      );
    }
  });
});

describe("the pass's Slack send", () => {
  // SpanKind in @opentelemetry/api, which this package does not depend on.
  const CLIENT = 2;

  const rest = {
    secrets: { get: async () => null },
    consoleOrigin: null,
    logger: createLogger({ level: "error", sinks: [] }),
  } as unknown as Omit<SlackOutboundDeps, "fetch" | "apiUrl">;

  test("the outbound wiring's deps carry a fetch that draws a CLIENT span per Slack call", async () => {
    const names: string[] = [];
    const tracer = createOtelTracer({
      serviceName: "werft-slack",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: {
        export(batch, done) {
          for (const span of batch) {
            if (span.kind === CLIENT) names.push(span.name);
          }
          done({ code: 0 });
        },
        shutdown: async () => {},
      },
    });
    const slack = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ ok: true }),
    });
    try {
      const apiUrl = `http://127.0.0.1:${slack.port}/api`;
      const { fetch: carried } = slackOutboundDeps(tracer, { ...rest, apiUrl });
      expect(carried).toBeDefined();
      // A Slack call draws its span under the span of the event or row it serves.
      await tracer.withSpan(
        "werft.slack_event",
        { kind: "consumer", parent: "root" },
        async () => {
          await carried?.(`${apiUrl}/chat.postMessage`, { method: "POST" });
        },
      );
      await tracer.shutdown();
    } finally {
      slack.stop(true);
    }
    expect(names).toEqual(["POST"]);
  });

  test("with tracing off, nothing is carried and the global fetch sends", () => {
    expect(slackSend(undefined)).toEqual({});
    expect(
      slackOutboundDeps(undefined, { ...rest, apiUrl: "http://slack.invalid" }),
    ).not.toHaveProperty("fetch");
  });
});

describe("slackWaitMs", () => {
  test("each Slack wait is the console's seconds, in ms, read at each pass", async () => {
    for (const [key, saved, ms] of [
      ["slack_input_hold_sec", 1, 1000],
      ["slack_input_hold_sec", 86_400, 86_400_000],
      ["slack_task_reply_wait_sec", 0, 0],
      ["slack_task_reply_wait_sec", 3600, 3_600_000],
    ] as const) {
      const asked: string[] = [];
      expect(
        await slackWaitMs(
          {
            get: async (name) => {
              asked.push(name);
              return saved as never;
            },
          },
          key,
        ),
      ).toEqual({ ms, unread: null });
      expect(asked).toEqual([key]);
    }
  });

  test("the reply wait is the console's, not a different one the role's environment still holds, and the default once none is saved", async () => {
    const client = await migratedPGlite();
    const previous = process.env.SLACK_ROLE_TASK_REPLY_WAIT_SEC;
    process.env.SLACK_ROLE_TASK_REPLY_WAIT_SEC = "5";
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const logger = createLogger({ sinks: [] });
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_task_reply_wait_sec",
        60,
      );
      const wait = () =>
        slackWaitMs(
          installationConfigOf(db, logger),
          "slack_task_reply_wait_sec",
        );
      expect(await wait()).toEqual({ ms: 60_000, unread: null });
      await db.execute(sql`
        DELETE FROM installation_config
        WHERE key = 'slack_task_reply_wait_sec'`);
      expect(await wait()).toEqual({ ms: 30_000, unread: null });
    } finally {
      if (previous === undefined) {
        delete process.env.SLACK_ROLE_TASK_REPLY_WAIT_SEC;
      } else process.env.SLACK_ROLE_TASK_REPLY_WAIT_SEC = previous;
      await client.close();
    }
  });

  test("a wait that cannot be read is none, and hands back why", async () => {
    const refused = new InstallationConfigUnavailableError(
      "slack_task_reply_wait_sec",
    );
    expect(
      await slackWaitMs(
        {
          get: async () => {
            throw refused;
          },
        },
        "slack_task_reply_wait_sec",
      ),
    ).toEqual({ ms: null, unread: refused });
  });

  test("any other failure of the read is no blocked setting, and is thrown", async () => {
    const broken = new Error("the database went away");
    expect(
      await slackWaitMs(
        {
          get: async () => {
            throw broken;
          },
        },
        "slack_input_hold_sec",
      ).catch((error: unknown) => error),
    ).toBe(broken);
  });
});

function warnings() {
  const lines: Array<{ message: string; fields?: unknown }> = [];
  return {
    lines,
    warn: (message: string, fields?: unknown) => {
      lines.push({ message, fields });
    },
  };
}

describe("slackCloseLinks", () => {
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

describe("slackInboxPassSettings", () => {
  test("the reply wait is the saved reply seconds and the hold is the saved hold seconds, each from its own key", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const store = createPostgresInstallationConfigStore(db);
      await store.importValue("slack_input_hold_sec", 120);
      await store.importValue("slack_task_reply_wait_sec", 45);
      await store.importValue("slack_close_links", false);
      const logger = createLogger({ sinks: [] });
      const config = installationConfigOf(db, logger);
      expect(await slackInboxPassSettings(config, logger)).toEqual({
        taskReplyWaitMs: 45_000,
        closeLinks: false,
      });
      expect(
        (await slackOutboxPassSettings(config, slackRoleSettings(), logger))
          .inputHoldMs,
      ).toBe(120_000);
    } finally {
      await client.close();
    }
  });

  test("settings that cannot be read are no reply wait and links that will close", async () => {
    expect(
      await slackInboxPassSettings(
        {
          get: async (key) => {
            throw new InstallationConfigUnavailableError(key);
          },
        },
        createLogger({ sinks: [] }),
      ),
    ).toEqual({ taskReplyWaitMs: null, closeLinks: true });
  });
});

describe("slackOutboxPassSettings", () => {
  test("a pass closes links only as the console's saved slack_close_links says", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const settings = slackRoleSettings();
      const logger = createLogger({ sinks: [] });
      const pass = () =>
        slackOutboxPassSettings(
          installationConfigOf(db, logger),
          settings,
          logger,
        );
      // Nothing saved: the default closes them, and holds an hour.
      expect(await pass()).toEqual({
        batchSize: settings.batchSize,
        leaseMs: settings.leaseMs,
        inputHoldMs: 3_600_000,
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
      const logger = createLogger({ sinks: [] });
      const blocked = await slackOutboxPassSettings(
        installationConfigOf(db, logger),
        slackRoleSettings(),
        logger,
      );
      expect(blocked.closeLinks).toBe(false);
      expect(blocked.unread?.message).toBe(
        new InstallationConfigUnavailableError("slack_close_links").message,
      );
    } finally {
      await client.close();
    }
  });

  test("the hold is the console's seconds, and a different old variable is not read", async () => {
    const client = await migratedPGlite();
    const previous = process.env.SLACK_ROLE_INPUT_HOLD_SEC;
    process.env.SLACK_ROLE_INPUT_HOLD_SEC = "5";
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_input_hold_sec",
        120,
      );
      const logger = createLogger({ sinks: [] });
      expect(
        (
          await slackOutboxPassSettings(
            installationConfigOf(db, logger),
            slackRoleSettings(),
            logger,
          )
        ).inputHoldMs,
      ).toBe(120_000);
    } finally {
      if (previous === undefined) delete process.env.SLACK_ROLE_INPUT_HOLD_SEC;
      else process.env.SLACK_ROLE_INPUT_HOLD_SEC = previous;
      await client.close();
    }
  });

  test("a blocked hold leaves held rows held, says so naming only the key, and hands the pass its failure", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_input_hold_sec",
        { refused_env: "SLACK_ROLE_INPUT_HOLD_SEC" },
      );
      const log = warnings();
      const blocked = await slackOutboxPassSettings(
        installationConfigOf(db, log),
        slackRoleSettings(),
        log,
      );
      expect(blocked.inputHoldMs).toBeNull();
      expect(blocked.closeLinks).toBe(true);
      expect(blocked.unread?.key).toBe("slack_input_hold_sec");
      expect(log.lines).toContainEqual({
        message: "Slack held rows left held: their setting cannot be read",
        fields: {
          error: new InstallationConfigUnavailableError("slack_input_hold_sec")
            .message,
          setting: "slack_input_hold_sec",
        },
      });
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
      const logger = createLogger({ sinks: [] });
      const outcome = await slackOutboxPass(
        installationConfigOf(db, logger),
        slackRoleSettings(),
        logger,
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

  test("a blocked hold still drains the outbox, closing no held row, then fails the pass", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      await createPostgresInstallationConfigStore(db).importValue(
        "slack_input_hold_sec",
        { refused_env: "SLACK_ROLE_INPUT_HOLD_SEC" },
      );
      const logger = createLogger({ sinks: [] });
      const drained: Array<number | null | undefined> = [];
      const outcome = await slackOutboxPass(
        installationConfigOf(db, logger),
        slackRoleSettings(),
        logger,
        async (settings) => {
          drained.push(settings.inputHoldMs);
          return idle;
        },
      ).then(
        () => "ended" as const,
        (error: unknown) => error,
      );
      expect(drained).toEqual([null]);
      expect((outcome as InstallationConfigUnavailableError).key).toBe(
        "slack_input_hold_sec",
      );
    } finally {
      await client.close();
    }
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
      const logger = createLogger({ sinks: [] });
      const outcome = await slackRoutinesThenOutbox(
        installationConfigOf(db, logger),
        slackRoleSettings(),
        logger,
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

test("a pass sends the answers of the turns it ended before any other step, and the outbox again last", async () => {
  const source = await Bun.file(new URL("./main.ts", import.meta.url)).text();
  const pass = source.slice(source.indexOf("async function slackPass("));
  const order = [
    "await slackMentionTurnEndings(",
    "if (mentions.ended > 0) {\n      const sent = await drainOutbox({",
    "await slackFollowUpStep(",
    "await slackRoutinesThenOutbox(",
    "drainOutbox({\n          ...outboxSettings,",
  ].map((step) => pass.indexOf(step));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

// The other half of the api role's, in conversation-turns-wiring.test.ts.
test("every Slack call of a pass goes through what hears a private channel", async () => {
  const source = await Bun.file(new URL("./main.ts", import.meta.url)).text();
  const from = source.indexOf("async function slackPass(");
  const pass = source.slice(from, source.indexOf("\n}\n", from));
  const heard = `const calling = hearingPrivateChannels({
      db,
      secretKey,
      logger,
      apiUrl: slackApiUrlFrom(environment),
      ...slackSend(otel),
    });
    const send = { fetch: calling.fetch };`;
  expect(pass).toContain(heard);
  // No step makes a way to Slack of its own past the one above.
  const rest = pass.replace(heard, "");
  expect(rest).not.toMatch(/slackSend\(|slackApiUrlFrom\(|\bfetch\b/);
  // These bring their own, so what hears comes last over it.
  const outbound = rest.slice(rest.indexOf("wireSlackOutbound({"));
  expect(outbound.slice(0, outbound.indexOf("});"))).toEndWith(
    "...send,\n    ",
  );
  expect(rest.match(/slackSessionHandler\(\{[^}]*\}/)?.[0]).toContain(
    "...send,",
  );
});

test("each drain of the outbox is handed what the role keeps between passes", async () => {
  const source = await Bun.file(new URL("./main.ts", import.meta.url)).text();
  const drain = source.slice(
    source.indexOf("const drainOutbox = ("),
    source.indexOf("...by,"),
  );
  for (const kept of ["readersUntold", "dmOpenWait", "enqueueErrors"]) {
    expect(drain).toContain(`\n        ${kept},`);
  }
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
        agentName: async (agentId) =>
          agentId === "agent-1" ? "Payments Agent" : null,
      },
      {
        turnId: 1 as never,
        workspaceId: "ws-1",
        agentId: "agent-1",
        subject: { slackUserId: "U0ASKER" } as never,
        thread: {
          appId: "app-1",
          teamId: "T0TEAM",
          channelId: "C0ROOM1",
          threadTs: "100.000100",
          messageTs: "100.000100",
        },
      },
      { message: "taskConnect", link_url },
    );
    expect(told).toBe(true);
    const body = {
      tells: "taskConnect" as const,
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
            text: `👉 ${slackOutboxText(body)}`,
            verbatim: true,
          },
        ],
      },
    ]);
    expect(posted).toEqual([
      {
        channelId: "C0ROOM1",
        userId: "U0ASKER",
        // A new mention in the channel: shown there, not under its thread.
        threadTs: "",
        text: slackOutboxText(body),
        blocks: notice.blocks,
        username: "Werft · Payments Agent",
        iconUrl: SLACK_WERFT_ICON_URL,
      },
    ]);
  });

  test.each([
    ["a mention inside a thread", {}, "100.000100"],
    ["an emoji on a reply", { aboutTs: "150.000150" }, "100.000100"],
    // Its thread may have no reply yet, and then shows nothing.
    ["an emoji on a message of the channel", { aboutTs: "100.000100" }, ""],
  ])("%s is told where it is seen", async (_what, about, threadTs) => {
    const threads: string[] = [];
    await tellSlackRequester(
      {
        logger: { warn: () => {} },
        botToken: async () => "bot",
        outbox: { readerLocale: async () => "en" },
        slack: {
          postEphemeral: async (_token, input) => {
            threads.push(input.threadTs);
            return {
              httpStatus: 200,
              retryAfterHeader: null,
              body: { ok: true },
            };
          },
        },
        agentName: async () => null,
      },
      {
        turnId: 1 as never,
        workspaceId: "ws-1",
        agentId: "agent-1",
        subject: { slackUserId: "U0ASKER" } as never,
        thread: {
          appId: "app-1",
          teamId: "T0TEAM",
          channelId: "C0ROOM1",
          threadTs: "100.000100",
          messageTs: "200.000200",
          ...about,
        },
      },
      { message: "taskConnect" },
    );
    expect(threads).toEqual([threadTs]);
  });
});
