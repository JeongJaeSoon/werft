import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  type Database,
  type PassLockClient,
  secretValues,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { SecretKey, sealSecret, UsageError } from "@werft-ai/platform";
import {
  type FakeKeyWrapper,
  fakeKeyRef,
  fakeKeyWrapper,
} from "@werft-ai/platform/testing/key-wrapper";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { ConfiguredKey } from "../wiring/secret-box.ts";
import { UNREADABLE_ARGS } from "./cli-args.ts";
import {
  masterKeyRewrapMain,
  parseMasterKeyRewrap,
} from "./master-key-rewrap.ts";

// A key's text is never handed to expect() as a value: a failing match would
// print it. Each check asks a yes or no of the text instead.

const hexKey = () => randomBytes(32).toString("hex");

/** Files by path; a path not in it cannot be read. */
const filesOf =
  (files: Record<string, string>) =>
  (path: string): string => {
    const text = files[path];
    if (text === undefined) throw new Error("ENOENT");
    return text;
  };

const ARGS = ["--old-key-file", "/keys/old", "--new-key-file", "/keys/new"];

function refusal(argv: string[], files: Record<string, string>): string {
  try {
    parseMasterKeyRewrap(argv, filesOf(files));
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("master-key-rewrap arguments", () => {
  test("two different keys, each with a trailing newline, are read from their files", () => {
    const oldHex = hexKey();
    const newHex = hexKey();
    const command = parseMasterKeyRewrap(
      ARGS,
      filesOf({ "/keys/old": `${oldHex}\n`, "/keys/new": `${newHex}\r\n` }),
    );
    const holds = (key: ConfiguredKey, hex: string) =>
      key.kind === "key" && key.key.bytes().equals(Buffer.from(hex, "hex"));
    expect(holds(command.oldKey, oldHex)).toBe(true);
    expect(holds(command.newKey, newHex)).toBe(true);
    const printed = JSON.stringify(command);
    expect(printed.includes(oldHex) || printed.includes(newHex)).toBe(false);
  });

  test("the same key in both files, in upper and lower case, is refused without its text", () => {
    const hex = hexKey();
    const message = refusal(ARGS, {
      "/keys/old": hex,
      "/keys/new": `${hex.toUpperCase()}\n`,
    });
    expect(message).toStartWith(
      "--old-key-file and --new-key-file hold the same key",
    );
    expect(message.toLowerCase().includes(hex)).toBe(false);
  });

  test.each([
    ["the old", "--old-key-file", "/keys/old"],
    ["the new", "--new-key-file", "/keys/new"],
  ])(
    "%s file holding a key one character short is refused without its text",
    (_name, option, path) => {
      const files = { "/keys/old": hexKey(), "/keys/new": hexKey() };
      const short = (files[path as keyof typeof files] as string).slice(1);
      files[path as keyof typeof files] = short;
      const message = refusal(ARGS, files);
      expect(message).toStartWith(
        `the file ${option} names must be 64 hexadecimal characters`,
      );
      expect(message.toLowerCase().includes(short)).toBe(false);
    },
  );

  test("a file that cannot be read is named by its option", () => {
    const message = refusal(ARGS, { "/keys/new": hexKey() });
    expect(message).toStartWith(
      "--old-key-file names a file this process cannot read",
    );
  });

  test.each([
    ["no options", []],
    ["only the old file", ["--old-key-file", "/keys/old"]],
    ["only the new file", ["--new-key-file", "/keys/new"]],
  ])("%s: both files are required", (_name, argv) => {
    expect(refusal(argv, {})).toStartWith(
      "--old-key-file and --new-key-file are both required",
    );
  });

  test.each([
    ["a key on the command line", ["--old-key", hexKey()]],
    ["a positional", [...ARGS, "extra"]],
    ["an option without its value", ["--old-key-file"]],
  ])("%s is refused as unreadable, without what was typed", (_name, argv) => {
    const message = refusal(argv, {});
    expect(message).toStartWith(UNREADABLE_ARGS);
    expect(
      argv.some((word) => word.length > 20 && message.includes(word)),
    ).toBe(false);
  });
});

describe("master-key-rewrap as an operator runs it", () => {
  const OLD_PATH = `/run/keys/${randomUUID()}-old`;
  const NEW_PATH = `/run/keys/${randomUUID()}-new`;

  /** A stored secret, `value`, sealed under `sealedUnder`; its row id. */
  async function insertSecret(
    db: Database,
    workspaceId: string,
    purpose: string,
    sealedUnder: SecretKey,
    value: string,
  ): Promise<string> {
    const fields = {
      id: randomUUID(),
      workspaceId,
      ownerRef: "workspace" as const,
      purpose,
      secretVersion: 1,
      keyVersion: 1,
    };
    const sealed = sealSecret(sealedUnder, fields, value);
    await db.insert(secretValues).values({
      ...fields,
      nonce: sealed.nonce,
      ciphertext: sealed.ciphertext,
      last4: value.slice(-4),
    });
    return fields.id;
  }

  /** A database with one stored secret, `value`, sealed under `sealedUnder`. */
  async function scene(sealedUnder: SecretKey, value: string) {
    const pool = await migratedPGlite();
    const db = drizzle(pool, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "rewrap", name: "rewrap" });
    const rowId = await insertSecret(
      db,
      workspaceId,
      "slack_config_token",
      sealedUnder,
      value,
    );
    return { pool, db, workspaceId, rowId };
  }

  /**
   * `db`, where a second secret is sealed under `oldKey` right after the
   * first row's transaction, the last of the run: an api left running.
   */
  function withLateRow(
    db: Database,
    workspaceId: string,
    oldKey: SecretKey,
    value: string,
  ) {
    const late = { id: "" };
    let transactions = 0;
    const proxy = new Proxy(db, {
      get(target, property) {
        const field = Reflect.get(target, property);
        if (property !== "transaction") {
          return typeof field === "function" ? field.bind(target) : field;
        }
        return async (work: (tx: Database) => Promise<unknown>) => {
          const done = await target.transaction(work);
          transactions += 1;
          if (transactions === 1) {
            late.id = await insertSecret(
              target,
              workspaceId,
              "slack_signing_secret",
              oldKey,
              value,
            );
          }
          return done;
        };
      },
    });
    return { db: proxy, late };
  }

  async function run(sealedUnder: "old" | "stray" | "late") {
    const oldHex = hexKey();
    const newHex = hexKey();
    const value = randomBytes(24).toString("base64url");
    const key = (hex: string) => SecretKey.fromHex(hex, "test");
    const scened = await scene(
      sealedUnder === "stray" ? key(hexKey()) : key(oldHex),
      value,
    );
    const { pool } = scened;
    const late =
      sealedUnder === "late"
        ? withLateRow(scened.db, scened.workspaceId, key(oldHex), value)
        : null;
    const db = late?.db ?? scened.db;
    const out: string[] = [];
    const err: string[] = [];
    try {
      const exit = await masterKeyRewrapMain(
        ["--old-key-file", OLD_PATH, "--new-key-file", NEW_PATH],
        {
          env: { DATABASE_URL: "postgres://unused" },
          out: (line) => out.push(line),
          err: (line) => err.push(line),
          openDatabase: async () => ({ db, close: async () => {} }),
          readFile: filesOf({ [OLD_PATH]: oldHex, [NEW_PATH]: newHex }),
          now: () => new Date("2026-12-16T05:00:00.000Z"),
        },
      );
      const printed = [...out, ...err].join("\n").toLowerCase();
      const leaks = [oldHex, newHex, OLD_PATH, NEW_PATH, value].filter((text) =>
        printed.includes(text.toLowerCase()),
      ).length;
      const rowId = late === null ? scened.rowId : late.late.id;
      return { exit, out, err, leaks, rowId };
    } finally {
      await pool.close();
    }
  }

  test("[보안] done: exit 0 and one summary line of counts and a time, with no key, key file path or value in anything printed", async () => {
    const { exit, out, err, leaks } = await run("old");
    expect(leaks).toBe(0);
    expect(exit).toBe(0);
    expect(err).toEqual([]);
    expect(out.map((line) => JSON.parse(line))).toEqual([
      {
        at: "2026-12-16T05:00:00.000Z",
        done: true,
        tables: {
          egress_cas: { rewrapped: 0, already_new: 0, skipped: 0 },
          secret_values: { rewrapped: 1, already_new: 0, skipped: 0 },
          mcp_token_revocations: { rewrapped: 0, already_new: 0, skipped: 0 },
          conversation_turn_queue: { rewrapped: 0, already_new: 0, skipped: 0 },
        },
        skipped_turn_ids: [],
        stopped: null,
      },
    ]);
  }, 60_000);

  async function toService(
    change: (wrapper: FakeKeyWrapper) => void,
    oldFile?: string,
    connect?: () => Promise<PassLockClient>,
  ) {
    const oldHex = hexKey();
    const value = randomBytes(24).toString("base64url");
    const { pool, db } = await scene(SecretKey.fromHex(oldHex, "test"), value);
    const wrapper = fakeKeyWrapper();
    change(wrapper);
    const lines: string[] = [];
    try {
      const exit = await masterKeyRewrapMain(
        ["--old-key-file", OLD_PATH, "--new-key-file", NEW_PATH],
        {
          env: { DATABASE_URL: "postgres://unused" },
          out: (line) => lines.push(line),
          err: (line) => lines.push(line),
          openDatabase: async () => ({ db, connect, close: async () => {} }),
          readFile: filesOf({
            [OLD_PATH]: oldFile ?? oldHex,
            [NEW_PATH]: `${wrapper.ref}\n`,
          }),
          now: () => new Date("2026-12-27T00:00:00.000Z"),
          keyWrapperOf: async () => wrapper,
        },
      );
      const [row] = await db.select().from(secretValues);
      const printed = lines.join("\n").toLowerCase();
      expect(
        [oldHex, value, wrapper.ref].some((text) =>
          printed.includes(text.toLowerCase()),
        ),
      ).toBe(false);
      return { exit, lines, keyRef: row?.keyRef, ref: wrapper.ref };
    } finally {
      await pool.close();
    }
  }

  test("[보안] a file with a key service's address moves the values under it", async () => {
    const { exit, lines, keyRef, ref } = await toService(() => {});
    expect(exit).toBe(0);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      done: true,
      tables: { secret_values: { rewrapped: 1 } },
    });
    expect(keyRef).toBe(ref);
  }, 60_000);

  test("[보안] a key service that does not let it: exit 1 with the reason, and the value stays as it was", async () => {
    const { exit, lines, keyRef } = await toService((wrapper) => {
      wrapper.failing = "no_permission";
    });
    expect(exit).toBe(1);
    expect(JSON.parse(lines.find((line) => line[0] === "{") ?? "")).toEqual({
      at: "2026-12-27T00:00:00.000Z",
      done: false,
      key_service: "no_permission",
    });
    expect(keyRef).toBeNull();
  }, 60_000);

  /** The connection the run's lock is on; `free` is what the server answers. */
  function lockConnection(free: boolean) {
    const said: string[] = [];
    const connect = async (): Promise<PassLockClient> => ({
      async query(text) {
        said.push(text.includes("try_advisory_lock") ? "asked" : "unlocked");
        return { rows: [{ locked: free }] };
      },
      release: () => said.push("released"),
      on: () => {},
      off: () => {},
    });
    return { said, connect };
  }

  test("[보안] while another run holds the lock: exit 1, and the value stays as it was", async () => {
    const { said, connect } = lockConnection(false);
    const { exit, lines, keyRef } = await toService(
      () => {},
      undefined,
      connect,
    );
    expect(exit).toBe(1);
    expect(lines.join("\n")).toContain("another master-key-rewrap is running");
    expect(keyRef).toBeNull();
    expect(said).toEqual(["asked", "released"]);
  }, 60_000);

  test.each([
    ["ended", null, 0],
    ["stopped by the key service", "no_permission", 1],
  ] as const)(
    "a run that %s gives the lock back",
    async (_name, failing, code) => {
      const { said, connect } = lockConnection(true);
      const { exit } = await toService(
        (wrapper) => {
          wrapper.failing = failing;
        },
        undefined,
        connect,
      );
      expect(exit).toBe(code);
      expect(said).toEqual(["asked", "unlocked", "released"]);
    },
    60_000,
  );

  test("[보안] two keys neither of which is in use: exit 2 with what is wrong", async () => {
    const { exit, lines, keyRef } = await toService(() => {}, fakeKeyRef());
    expect(exit).toBe(2);
    expect(lines.join("\n")).toContain(
      "stored values are under neither of the two keys",
    );
    expect(keyRef).toBeNull();
  }, 60_000);

  test("[보안] stopped at a row neither key opens: exit 1, its table and id alone, with no key, key file path or value in anything printed", async () => {
    const { exit, out, err, leaks, rowId } = await run("stray");
    expect(leaks).toBe(0);
    expect(exit).toBe(1);
    expect(JSON.parse(out[0] as string).stopped).toEqual({
      table: "secret_values",
      id: rowId,
      reason: "opens_with_neither_key",
    });
    expect(err).toHaveLength(1);
    expect(err[0]).toStartWith(
      `master-key-rewrap: stopped at secret_values row ${rowId}: neither key opens it.`,
    );
  }, 60_000);

  test("[보안] a row that does not open under the new key at the end check: exit 1, its table and id alone, with no key, key file path or value in anything printed", async () => {
    const { exit, out, err, leaks, rowId } = await run("late");
    expect(leaks).toBe(0);
    expect(exit).toBe(1);
    expect(JSON.parse(out[0] as string)).toMatchObject({
      done: false,
      stopped: {
        table: "secret_values",
        id: rowId,
        reason: "does_not_open_with_new_key",
      },
    });
    expect(err).toHaveLength(1);
    expect(err[0]).toStartWith(
      `master-key-rewrap: secret_values row ${rowId} does not open under the new key;`,
    );
  }, 60_000);
});
