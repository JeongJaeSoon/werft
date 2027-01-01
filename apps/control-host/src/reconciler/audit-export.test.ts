import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import * as dbTables from "@werft-ai/db/schema";
import { decodeAuditBundle } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { auditExportObjectsOf, createAuditExportStep } from "./audit-export.ts";

const KEY = randomBytes(32).toString("hex");
// A value shaped like a provider key, made as the test runs.
const shaped = `sk-${randomBytes(18).toString("hex")}`;
const MINUTE = 60_000;

let client: PGlite;
let db: schema.Database;
let folder: string;
let keyFile: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: dbTables }) as unknown as schema.Database;
  folder = mkdtempSync(join(tmpdir(), "audit-export-"));
  keyFile = join(folder, "key");
  writeFileSync(keyFile, KEY);
  await client.query(
    "INSERT INTO werft_private.audit_export_key (value) VALUES ($1)",
    [KEY],
  );
});

afterEach(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});

/** The step over a bucket in memory, on a clock the scene moves. */
function scene(options: { stopAfterMs?: number } = {}) {
  const lines: { fields: unknown; level: string; message: string }[] = [];
  const stored = new Map<
    string,
    { body: Uint8Array; held: boolean; version: string }
  >();
  const state = {
    asked: 0,
    closed: 0,
    disabled: false,
    dryRun: false,
    enabled: true,
    /** What the bucket does before it takes an object. */
    onPut: async () => {},
    /** Past the database's clock. */
    ahead: 0,
  };
  const step = createAuditExportStep({
    keyFile,
    now: () => Date.now() + state.ahead,
    ...options,
    objectsOf: () =>
      state.disabled
        ? null
        : {
            close() {
              state.closed += 1;
            },
            async get(key, version) {
              const found = stored.get(key);
              return found?.version === version ? found?.body : undefined;
            },
            async hold(key) {
              const found = stored.get(key);
              if (found === undefined) throw new Error("no such object");
              found.held = true;
            },
            async putImmutable(key, body) {
              state.asked += 1;
              await state.onPut();
              const there = stored.get(key);
              if (there !== undefined) {
                return { outcome: "duplicate", version: there.version };
              }
              const version = `v${stored.size + 1}`;
              stored.set(key, { body, held: false, version });
              return { outcome: "created", version };
            },
          },
  });
  const log = (level: string) => (message: string, fields?: unknown) => {
    lines.push({ level, message, fields });
  };
  const run = () =>
    step({
      db,
      dryRun: state.dryRun,
      enabled: async () => state.enabled,
      environment: {},
      logger: { error: log("error"), info: log("info"), warn: log("warn") },
    });
  return { lines, run, state, stored };
}

const one = async <T>(text: string, values: unknown[] = []) => {
  const { rows } = await client.query<T>(text, values);
  const [row] = rows;
  if (row === undefined) throw new Error(`no row: ${text}`);
  return row;
};
const id = async (text: string, values: unknown[] = []) =>
  (await one<{ id: string }>(text, values)).id;
const marked = async () =>
  (
    await client.query<{ table_name: string }>(
      "SELECT table_name FROM audit_export_marks ORDER BY 1",
    )
  ).rows.map(({ table_name }) => table_name);
const status = async () => (await schema.readAuditExportProgress(db)).last;
const rest = () =>
  client.query(
    "UPDATE audit_export_marks SET marked_at = marked_at - interval '61 seconds'",
  );

/** One row each of three audited tables, in a workspace of their own. */
async function rows() {
  const workspaceId = await id(
    "INSERT INTO workspaces (id, slug, name, settings) VALUES (gen_random_uuid(), 'ws-' || gen_random_uuid()::text, 'Acme', '{}') RETURNING id",
  );
  const decision = await id(
    "INSERT INTO authz_decisions (id, at, owner_id, workspace_id, surface, action, resource_kind, outcome, reason_code, justification, policy_version, request_id) VALUES (gen_random_uuid(), now(), 'owner', $1::uuid, '{\"kind\":\"api\"}', 'session.read', 'session', 'deny', 'role', $2, 'v1', 'req') RETURNING id",
    [workspaceId, `asked with ${shaped}`],
  );
  const toolCall = await id(
    "INSERT INTO tool_call_audits (at, workspace_id, owner_id, session_id, turn_id, attempt_id, call_key, phase, tool_name, decision, basis, source, record_version) VALUES (now(), $1::uuid, 'owner', gen_random_uuid(), 9007199254740993, 'att_1', gen_random_uuid()::text, 'decided', 'Bash', 'allow', 'trusted_tool', 'worker_report', 1) RETURNING id",
    [workspaceId],
  );
  const receipt = await id(
    "INSERT INTO receipts (id, owner_id, operation, target_ref) VALUES (gen_random_uuid(), $1, 'set_audit_retention', '{}') RETURNING id",
    [workspaceId],
  );
  return { decision, receipt, toolCall, workspaceId };
}

const linesOf = (body: Uint8Array) =>
  decodeAuditBundle(body).map(
    (line) =>
      JSON.parse(line) as {
        id: string;
        row: Record<string, unknown>;
        table: string;
        version: number;
      },
  );
const idsIn = (stored: ReturnType<typeof scene>["stored"]) =>
  [...stored.values()].flatMap(({ body }) => linesOf(body).map(({ id }) => id));

describe("the reconciler's audit export step", () => {
  test("off, or on a dry run, it asks nothing of the bucket, starts nothing and notes nothing", async () => {
    await rows();
    const { lines, run, state, stored } = scene();
    state.enabled = false;
    await run();
    state.enabled = true;
    state.dryRun = true;
    await run();
    expect([state.asked, state.closed, stored.size]).toEqual([0, 0, 0]);
    expect(lines).toEqual([]);
    expect(await marked()).toEqual([]);
    expect(await status()).toBeNull();
    expect(
      (await client.query("SELECT 1 FROM audit_export_start")).rows,
    ).toEqual([]);
  });

  test("turned on, it sends the rows from before too, each object holding what the database holds with secrets hidden, and takes the marks down; a receipt waits a minute", async () => {
    const { decision, receipt, toolCall, workspaceId } = await rows();
    const { lines, run, state, stored } = scene();

    await run();

    const sent = [...stored].map(([key, object]) => ({
      key,
      held: object.held,
      lines: linesOf(object.body),
      text: decodeAuditBundle(object.body).join("\n"),
    }));
    expect(sent.map(({ key }) => key.split("/").slice(0, 3).join("/"))).toEqual(
      [
        `audit-log/${workspaceId}/authz_decisions`,
        `audit-log/${workspaceId}/tool_call_audits`,
      ],
    );
    expect(sent.map(({ held }) => held)).toEqual([true, true]);
    expect(
      sent.map(({ lines: of }) => of.map((line) => [line.table, line.id])),
    ).toEqual([
      [["authz_decisions", decision]],
      [["tool_call_audits", toolCall]],
    ]);
    const { row } = await one<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(t) AS row FROM authz_decisions t",
    );
    expect(sent[0]?.lines[0]?.row).toEqual({
      ...row,
      justification: "asked with [REDACTED]",
    });
    expect(sent[0]?.text).not.toContain(shaped);
    // The digits the database printed, past what a JavaScript number holds.
    expect(sent[1]?.text).toContain('"turn_id":9007199254740993');

    const recorded = await client.query<{
      object_key: string;
      row_count: number;
      sha256: string;
      version_id: string;
    }>(
      "SELECT object_key, version_id, sha256, row_count FROM audit_export_bundles ORDER BY table_name",
    );
    expect(recorded.rows).toEqual(
      [...stored].map(([key, object]) => ({
        object_key: key,
        version_id: object.version,
        sha256: createHash("sha256").update(object.body).digest("hex"),
        row_count: 1,
      })),
    );
    expect(await marked()).toEqual(["receipts"]);
    expect(await status()).toMatchObject({
      state: "running",
      locked: true,
      uploadedAt: expect.any(Date),
    });
    expect(lines).toEqual([
      {
        level: "info",
        message: "Audit export pass completed",
        fields: {
          bundles: 2,
          rows: 2,
          bytes: expect.any(Number),
          failed: 0,
          backlog_marked: 3,
        },
      },
    ]);
    expect(state.closed).toBe(1);

    await rest();
    await run();
    expect(await marked()).toEqual([]);
    expect(idsIn(stored)).toEqual([decision, toolCall, receipt]);
  });

  test("turned off and on again, it sends what was written meanwhile and loses no row", async () => {
    const before = await rows();
    const { run, state, stored } = scene();
    await run();
    state.enabled = false;
    const meanwhile = await rows();
    await run();
    expect(stored.size).toBe(2);
    state.enabled = true;
    await rest();
    await run();
    expect(idsIn(stored).sort()).toEqual(
      [before, meanwhile]
        .flatMap((each) => [each.decision, each.receipt, each.toolCall])
        .sort(),
    );
    expect(await marked()).toEqual([]);
  });

  test("[보안] with a key the database does not hold, or none, it uploads nothing; it says so once the time an upgrade takes has passed, and goes on when the file is right", async () => {
    await rows();
    const { lines, run, state, stored } = scene();
    writeFileSync(keyFile, randomBytes(32).toString("hex"));
    await run();
    expect(state.asked).toBe(0);
    expect((await status())?.state).toBe("key_differs");
    expect(lines).toEqual([]);

    state.ahead = 11 * MINUTE;
    await run();
    expect(lines).toEqual([
      {
        level: "error",
        message: "Audit export is stopped; the rows wait in the database",
        fields: { reason: "key_differs", since: expect.any(String) },
      },
    ]);
    // One line for a while, not one a pass.
    await run();
    expect(lines).toHaveLength(1);

    rmSync(keyFile);
    await run();
    expect((await status())?.state).toBe("key_missing");
    expect(state.asked).toBe(0);

    writeFileSync(keyFile, KEY);
    await run();
    expect((await status())?.state).toBe("running");
    expect(stored.size).toBe(2);
  });

  test("a bucket that fails is said at once and left alone for five minutes; the rows wait and then go out", async () => {
    await rows();
    const { lines, run, state, stored } = scene();
    state.onPut = async () => {
      throw new Error("SlowDown");
    };
    await run();
    expect(await status()).toMatchObject({
      state: "object_store_failed",
      uploadedAt: null,
    });
    expect(lines.map(({ level, message }) => [level, message])).toEqual([
      ["warn", "Audit export interrupted; the rows wait"],
      ["info", "Audit export pass completed"],
      ["error", "Audit export is stopped; the rows wait in the database"],
    ]);
    expect(state.asked).toBe(1);

    state.onPut = async () => {};
    state.ahead = 4 * MINUTE;
    await run();
    expect(state.asked).toBe(1);
    state.ahead = 6 * MINUTE;
    await run();
    expect(stored.size).toBe(2);
    expect((await status())?.state).toBe("running");
  });

  test("stops waiting on a bucket that never answers: the store is closed, and the reconciler's pass goes on", async () => {
    await rows();
    const { lines, run, state } = scene({ stopAfterMs: 300 });
    state.onPut = () => new Promise<never>(() => {});
    await run();
    expect(state.closed).toBe(1);
    expect((await status())?.state).toBe("object_store_failed");
    expect(lines).toContainEqual({
      level: "warn",
      message: "Audit export stopped waiting; the rows wait",
      fields: { waited_ms: 300, waited_on: "object_store" },
    });
  });

  test("where the object store is off it says so and marks nothing", async () => {
    await rows();
    const { run, state } = scene();
    state.disabled = true;
    await run();
    expect(await status()).toMatchObject({
      state: "object_store_disabled",
      locked: null,
    });
    expect(await marked()).toEqual([]);
  });

  test("rows of one table it cannot read are said, while the others go out; it says so no more once they are read", async () => {
    const { lines, run, stored } = scene();
    await run();
    const { decision, toolCall } = await rows();
    await client.query("ALTER TABLE authz_decisions RENAME TO away");
    await run();
    expect(await status()).toMatchObject({
      state: "rows_failed",
      uploadedAt: expect.any(Date),
    });
    expect(idsIn(stored)).toEqual([toolCall]);
    expect(lines.at(-1)).toEqual({
      level: "error",
      message: "Audit export is stopped; the rows wait in the database",
      fields: { reason: "rows_failed", since: expect.any(String) },
    });

    await client.query("ALTER TABLE away RENAME TO authz_decisions");
    await run();
    expect((await status())?.state).toBe("running");
    expect(idsIn(stored)).toEqual([toolCall, decision]);
  });

  test("never fails the reconciler's pass: a database that fails is a warning", async () => {
    const { lines, run, state } = scene();
    await client.query("DROP TABLE audit_export_start CASCADE");
    await run();
    expect(lines.map(({ level, message }) => [level, message])).toEqual([
      ["warn", "Audit export skipped"],
    ]);
    expect(state.closed).toBe(1);
  });
});

describe("the object store as the reconciler's settings name it", () => {
  const logger = { warn: () => {} };
  const s3 = {
    AWS_ACCESS_KEY_ID: "id",
    AWS_REGION: "ap-northeast-1",
    AWS_SECRET_ACCESS_KEY: randomBytes(18).toString("base64url"),
    S3_BUCKET: "claude-sessions",
  };

  test("is none where it is turned off", () => {
    expect(
      auditExportObjectsOf({ CHECKPOINT_OBJECT_STORE: "disabled" }, logger),
    ).toBeNull();
  });

  test.each([
    ["locked", true],
    ["unversioned", false],
  ] as const)(
    "over a bucket named %s can hold an object: %p",
    (CHECKPOINT_OBJECT_PROTECTION, holds) => {
      const objects = auditExportObjectsOf(
        { ...s3, CHECKPOINT_OBJECT_PROTECTION },
        logger,
      );
      expect(objects?.hold !== undefined).toBe(holds);
      objects?.close();
    },
  );
});
