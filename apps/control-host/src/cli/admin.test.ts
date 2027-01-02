import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "@werft-ai/db/schema";
import {
  createLogger,
  MemoryLogSink,
  PARAMS_WITHHELD,
} from "@werft-ai/observability";
import type { IdentityStore, IssueSetupLinkInput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { hashWebSessionToken } from "../api/auth.ts";
import type { withJobDatabase } from "../job-database.ts";
import {
  auditLogger,
  auditSetupLinkIssued,
  bootstrapOwner,
  containerLogSink,
  parseBootstrapOwnerArgs,
  parseSetPrimaryOwnerArgs,
  runAdmin,
  setPrimaryOwner,
  setupLinkFile,
} from "./admin.ts";

const EXPIRES = new Date("2026-11-25T10:00:00.000Z");

function fakeStore(outcome: "issued" | "admin_exists" = "issued") {
  const calls: IssueSetupLinkInput[] = [];
  const store: Pick<IdentityStore, "issueSetupLink"> = {
    async issueSetupLink(input) {
      calls.push(input);
      return outcome === "issued"
        ? { outcome, expiresAt: EXPIRES }
        : { outcome };
    },
  };
  return { store, calls };
}

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "bootstrap-owner-"));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

describe("parseBootstrapOwnerArgs", () => {
  test("takes the address normalized and the file", () => {
    expect(
      parseBootstrapOwnerArgs([
        "bootstrap-owner",
        "--email",
        " Owner@Example.COM ",
        "--out",
        "/tmp/link.json",
      ]),
    ).toEqual({ email: "owner@example.com", out: "/tmp/link.json" });
  });

  test.each([
    [[]],
    [["setup-link", "--email", "a@example.com", "--out", "f"]],
    [["bootstrap-owner", "--out", "f"]],
    [["bootstrap-owner", "--email", "not-an-address", "--out", "f"]],
    [["bootstrap-owner", "--email", "a@former.invalid", "--out", "f"]],
    [["bootstrap-owner", "--email", "a@example.com"]],
    [["bootstrap-owner", "--email", "a@example.com", "--out", "f", "x"]],
    // No way to hand the command a password.
    [
      [
        "bootstrap-owner",
        "--email",
        "a@example.com",
        "--out",
        "f",
        "--password",
        "p",
      ],
    ],
  ])("refuses %j with the usage", (argv) => {
    expect(() => parseBootstrapOwnerArgs(argv)).toThrow(/usage: /);
  });
});

describe("setupLinkFile", () => {
  test("names the link as POST /v1/invites does, on CONSOLE_ORIGIN", () => {
    expect(
      JSON.parse(setupLinkFile("tok", EXPIRES, "https://console.example.com")),
    ).toEqual({
      accept_path: "/bootstrap#setup=tok",
      accept_url: "https://console.example.com/bootstrap#setup=tok",
      expires_at: "2026-11-25T10:00:00.000Z",
    });
  });

  test("accept_url is null without CONSOLE_ORIGIN", () => {
    expect(JSON.parse(setupLinkFile("tok", EXPIRES, null)).accept_url).toBe(
      null,
    );
  });
});

describe("bootstrapOwner", () => {
  test("writes the link to a new 0600 file and audits it without the token", async () => {
    const { dir, cleanup } = await scratch();
    try {
      const { store, calls } = fakeStore();
      const sink = new MemoryLogSink();
      const out = join(dir, "owner-link.json");
      const result = await bootstrapOwner(
        { email: "owner@example.com", out },
        {
          store,
          consoleOrigin: "https://console.example.com",
          audit: createLogger({ sinks: [sink] }),
        },
      );
      expect(result).toEqual({
        outcome: "issued",
        path: out,
        expiresAt: EXPIRES,
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.email).toBe("owner@example.com");
      expect(calls[0]?.ttlMs).toBe(24 * 60 * 60 * 1000);
      expect((await stat(out)).mode & 0o777).toBe(0o600);
      const written = JSON.parse(await readFile(out, "utf8"));
      const token = String(written.accept_path).split("#setup=")[1] ?? "";
      expect(token.length).toBeGreaterThanOrEqual(43);

      expect(sink.records).toHaveLength(1);
      const line = JSON.stringify(sink.records[0]);
      expect(sink.records[0]).toMatchObject({
        event: "setup_link_issued",
        fields: {
          setup_link_id: calls[0]?.id,
          email: "owner@example.com",
          expires_at: "2026-11-25T10:00:00.000Z",
        },
      });
      expect(line).not.toContain(token);
      expect(line).not.toContain("#setup=");
      expect(line).not.toContain("/bootstrap");
    } finally {
      await cleanup();
    }
  });

  test("never overwrites an existing file and issues nothing then", async () => {
    const { dir, cleanup } = await scratch();
    try {
      const out = join(dir, "taken.json");
      await writeFile(out, "keep");
      const { store, calls } = fakeStore();
      await expect(
        bootstrapOwner(
          { email: "owner@example.com", out },
          { store, consoleOrigin: null, audit: createLogger({ sinks: [] }) },
        ),
      ).rejects.toThrow(/must not exist yet/);
      expect(calls).toHaveLength(0);
      expect(await readFile(out, "utf8")).toBe("keep");
    } finally {
      await cleanup();
    }
  });

  test("removes the file and audits nothing when an owner exists", async () => {
    const { dir, cleanup } = await scratch();
    try {
      const out = join(dir, "owner-link.json");
      const sink = new MemoryLogSink();
      const result = await bootstrapOwner(
        { email: "owner@example.com", out },
        {
          store: fakeStore("admin_exists").store,
          consoleOrigin: null,
          audit: createLogger({ sinks: [sink] }),
        },
      );
      expect(result).toEqual({ outcome: "admin_exists" });
      await expect(stat(out)).rejects.toThrow();
      expect(sink.records).toHaveLength(0);
    } finally {
      await cleanup();
    }
  });

  test("audits a link it issued even when the file cannot be written", async () => {
    const { dir, cleanup } = await scratch();
    try {
      const out = join(dir, "owner-link.json");
      const sink = new MemoryLogSink();
      const { store, calls } = fakeStore();
      // Not a URL: making the file's accept_url throws after the issue.
      await expect(
        bootstrapOwner(
          { email: "owner@example.com", out },
          {
            store,
            consoleOrigin: "not an origin",
            audit: createLogger({ sinks: [sink] }),
          },
        ),
      ).rejects.toThrow();
      expect(calls).toHaveLength(1);
      await expect(stat(out)).rejects.toThrow();
      expect(sink.records).toHaveLength(1);
      expect(sink.records[0]?.event).toBe("setup_link_issued");
    } finally {
      await cleanup();
    }
  });
});

describe("containerLogSink", () => {
  test("the audit logger writes even when LOG_LEVEL is error", async () => {
    const { dir, cleanup } = await scratch();
    const before = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = "error";
    try {
      const path = join(dir, "pid1-stdout");
      auditSetupLinkIssued(auditLogger(path), {
        id: "00000000-0000-4000-8000-000000000001",
        email: "owner@example.com",
        expiresAt: EXPIRES,
      });
      expect(await readFile(path, "utf8")).toContain(
        '"event":"setup_link_issued"',
      );
    } finally {
      if (before === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = before;
      await cleanup();
    }
  });

  test("appends the audit line to the container log", async () => {
    const { dir, cleanup } = await scratch();
    try {
      const path = join(dir, "pid1-stdout");
      const logger = createLogger({ sinks: [containerLogSink(path)] });
      auditSetupLinkIssued(logger, {
        id: "00000000-0000-4000-8000-000000000001",
        email: "owner@example.com",
        expiresAt: EXPIRES,
      });
      const [line, rest] = (await readFile(path, "utf8")).split("\n");
      expect(rest).toBe("");
      expect(JSON.parse(line ?? "")).toMatchObject({
        event: "setup_link_issued",
      });
    } finally {
      await cleanup();
    }
  });

  test("falls back to stderr, saying so on the same line", () => {
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    try {
      const logger = createLogger({
        sinks: [containerLogSink("/nonexistent-dir/pid1-stdout")],
      });
      auditSetupLinkIssued(logger, {
        id: "00000000-0000-4000-8000-000000000001",
        email: "owner@example.com",
        expiresAt: EXPIRES,
      });
      expect(stderr).toHaveBeenCalledTimes(1);
      const line = JSON.parse(String(stderr.mock.calls[0]?.[0]));
      expect(line).toMatchObject({
        event: "setup_link_issued",
        audit_sink: "stderr",
      });
      expect(line.audit_sink_error).toContain("/nonexistent-dir/pid1-stdout");
    } finally {
      stderr.mockRestore();
    }
  });
});

describe("set-primary-owner", () => {
  test("takes one email address and nothing else", () => {
    expect(
      parseSetPrimaryOwnerArgs([
        "set-primary-owner",
        "--email",
        "A@Example.com",
      ]),
    ).toEqual({ email: "a@example.com" });
    for (const argv of [
      ["set-primary-owner"],
      ["set-primary-owner", "--email", "not-an-address"],
      ["set-primary-owner", "--email", "a@example.com", "x"],
    ]) {
      expect(() => parseSetPrimaryOwnerArgs(argv)).toThrow("usage:");
    }
  });

  test("logs who was named, and only when the name moved", async () => {
    const sink = new MemoryLogSink();
    const audit = createLogger({ level: "info", sinks: [sink] });
    const named = {
      userId: "next",
      workspaceId: "ws",
      previousUserId: "previous",
      passwordLinkExpiresAt: null,
    };
    const set = (outcome: "set" | "unchanged") =>
      setPrimaryOwner(
        { email: "a@example.com" },
        { set: async () => ({ outcome, ...named }), audit },
      );
    await set("unchanged");
    expect(sink.records).toEqual([]);
    await set("set");
    expect(sink.records[0]).toMatchObject({
      event: "primary_owner_set",
      fields: {
        by: "operator_cli",
        user_id: "next",
        previous_user_id: "previous",
      },
    });
  });
});

describe("runAdmin set-primary-owner", () => {
  const argv = ["set-primary-owner", "--email", "nobody@example.com"];

  test("moves the role of an owner without a password to the owner it names", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema });
    const withDatabase: typeof withJobDatabase = (_name, _url, _log, work) =>
      work({ db: db as never, pool: undefined as never });
    const [owner, next, workspaceId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await db.insert(schema.users).values(
      [owner, next].map((id) => ({
        id,
        email: `${id}@example.com`,
        displayName: "p",
        passwordHash: null,
      })),
    );
    await db.insert(schema.workspaces).values({
      id: workspaceId,
      slug: "acme",
      name: "Acme",
    });
    await db.insert(schema.memberships).values(
      [owner, next].map((userId) => ({
        workspaceId,
        userId,
        role: "owner" as const,
      })),
    );
    await db.update(schema.workspaces).set({ primaryOwnerUserId: owner });
    const stdout = spyOn(console, "log").mockImplementation(() => {});
    const run = () =>
      runAdmin(
        ["set-primary-owner", "--email", `${next}@example.com`],
        {
          DATABASE_URL: "unused",
          CONSOLE_ORIGIN: "https://werft.example.com",
        },
        withDatabase,
      );
    try {
      expect(await run()).toBe(0);
      expect(stdout.mock.calls.at(-1)).toEqual([
        `set user_id=${next} workspace_id=${workspaceId}`,
      ]);
      expect(
        await db
          .select({ id: schema.workspaces.primaryOwnerUserId })
          .from(schema.workspaces),
      ).toEqual([{ id: next }]);
      expect(await run()).toBe(0);
      expect(stdout.mock.calls.at(-1)?.[0]).toStartWith("unchanged ");

      // Passwords closed: they are given a link to make theirs with.
      await db
        .update(schema.loginSettings)
        .set({ passwordLogin: "emergency_only", emergencyLoginUserId: owner });
      expect(await run()).toBe(0);
      const [said, link] = stdout.mock.calls.slice(-2).map(([line]) => line);
      expect(said).toContain("They create one with this link before ");
      const [opens, token] = link.split("#reset=");
      expect(opens).toBe("https://werft.example.com/password");
      const [stored] = await db
        .select({
          userId: schema.passwordResets.userId,
          tokenHash: schema.passwordResets.tokenHash,
        })
        .from(schema.passwordResets);
      expect(stored?.userId).toBe(next);
      expect(Buffer.from(stored?.tokenHash ?? [])).toEqual(
        Buffer.from(hashWebSessionToken(token)),
      );
    } finally {
      stdout.mockRestore();
      await client.close();
    }
  });

  test("a CONSOLE_ORIGIN no link can start with exits 2 before the database is opened", async () => {
    let opened = false;
    const withDatabase: typeof withJobDatabase = async () => {
      opened = true;
      throw new Error("opened");
    };
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await runAdmin(
          argv,
          { DATABASE_URL: "unused", CONSOLE_ORIGIN: "not an address" },
          withDatabase,
        ),
      ).toBe(2);
      expect(String(stderr.mock.calls.at(-1)?.[0])).toContain("CONSOLE_ORIGIN");
      expect(opened).toBe(false);
    } finally {
      stderr.mockRestore();
    }
  });

  test("exits 3 when no live owner has the address, and 1 without a database", async () => {
    const client = await migratedPGlite();
    const withDatabase: typeof withJobDatabase = (_name, _url, _log, work) =>
      work({ db: drizzle(client) as never, pool: undefined as never });
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await runAdmin(argv, { DATABASE_URL: "unused" }, withDatabase),
      ).toBe(3);
      expect(await runAdmin(argv, {}, withDatabase)).toBe(1);
      expect(stderr.mock.calls.at(-1)).toEqual(["DATABASE_URL is required"]);
    } finally {
      stderr.mockRestore();
      await client.close();
    }
  });
});

describe("runAdmin over a database that fails the query", () => {
  test("prints the failed statement on stderr, never a parameter's value", async () => {
    // It fails at the query that carries the planted value: the setup link's
    // insert with its email.
    const client = await migratedPGlite();
    await client.exec(
      "ALTER TABLE setup_links RENAME COLUMN email TO email_gone",
    );
    const withDatabase: typeof withJobDatabase = (_name, _url, _log, work) =>
      work({ db: drizzle(client) as never, pool: undefined as never });
    const planted = `planted-${crypto.randomUUID()}`;
    const { dir, cleanup } = await scratch();
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await runAdmin(
          [
            "bootstrap-owner",
            "--email",
            `${planted}@example.com`,
            "--out",
            join(dir, "setup-link"),
          ],
          { DATABASE_URL: "unused" },
          withDatabase,
        ),
      ).toBe(1);
      const printed = stderr.mock.calls
        .map((call) => call.map(String).join(" "))
        .join("\n");
      expect(printed).not.toContain(planted);
      expect(printed.match(/^Failed query: /gm)).toHaveLength(1);
      expect(printed.split(`\nparams: ${PARAMS_WITHHELD}`)).toHaveLength(2);
    } finally {
      stderr.mockRestore();
      await client.close();
      await cleanup();
    }
  });
});
