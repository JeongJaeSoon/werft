import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { type AuditExportPass, decodeAuditBundle } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  auditExportOver,
  auditExportPass,
  runAuditExport,
} from "./audit-export.ts";

const NOTHING: AuditExportPass = {
  bundles: 0,
  rows: 0,
  bytes: 0,
  backlogMarked: 0,
  failed: [],
};

function scene(
  options: {
    done?: Partial<AuditExportPass> | (() => never);
    dryRun?: boolean;
    open?: () => never;
    stopAfterMs?: number;
    unavailable?: string;
  } = {},
) {
  const lines: { fields: unknown; level: string; message: string }[] = [];
  const state = { budgets: [] as number[], closed: 0, opened: 0 };
  const run = () =>
    runAuditExport({
      dryRun: options.dryRun === true,
      ...(options.stopAfterMs === undefined
        ? {}
        : { stopAfterMs: options.stopAfterMs }),
      logger: {
        info: (message, fields) =>
          lines.push({ level: "info", message, fields }),
        warn: (message, fields) =>
          lines.push({ level: "warn", message, fields }),
      },
      open() {
        state.opened += 1;
        options.open?.();
        if (options.unavailable !== undefined) {
          return { unavailable: options.unavailable };
        }
        return {
          close() {
            state.closed += 1;
          },
          async pass({ budgetMs }) {
            state.budgets.push(budgetMs);
            return typeof options.done === "function"
              ? options.done()
              : { ...NOTHING, ...options.done };
          },
        };
      },
    });
  return { lines, run, state };
}

const fail = (message: string) => (): never => {
  throw new Error(message);
};

describe("the reconciler's audit export step", () => {
  test("opens no object store on a dry run", async () => {
    const { lines, run, state } = scene({ dryRun: true });
    await run();
    expect(state.opened).toBe(0);
    expect(lines).toEqual([]);
  });

  test("gives one pass five seconds, closes the store after it, and says nothing of a pass that had nothing to send", async () => {
    const { lines, run, state } = scene();

    await run();

    expect(state).toEqual({ budgets: [5_000], closed: 1, opened: 1 });
    expect(lines).toEqual([]);
  });

  test("an installation whose bucket cannot hold a copy runs no pass and logs why", async () => {
    const { lines, run, state } = scene({
      unavailable: "CHECKPOINT_OBJECT_STORE=disabled",
    });

    await run();

    expect(state).toEqual({ budgets: [], closed: 0, opened: 1 });
    expect(lines).toEqual([
      {
        level: "info",
        message: "Audit export is off; audit rows stay in the database",
        fields: { reason: "CHECKPOINT_OBJECT_STORE=disabled" },
      },
    ]);
  });

  test("a pass that sent bundles or marked old rows leaves one line with its counts", async () => {
    const { lines, run } = scene({
      done: { bundles: 3, rows: 2100, bytes: 40_960, backlogMarked: 1000 },
    });

    await run();

    expect(lines).toEqual([
      {
        level: "info",
        message: "Audit export pass completed",
        fields: {
          bundles: 3,
          rows: 2100,
          bytes: 40_960,
          failed: 0,
          backlog_marked: 1000,
        },
      },
    ]);
  });

  test("a table the bucket or the database failed is a warning, and its rows wait", async () => {
    const { lines, run, state } = scene({
      done: {
        failed: [{ table: "receipts", error: new Error("SlowDown") }],
      },
    });

    await run();

    expect(lines).toEqual([
      {
        level: "warn",
        message: "Audit export interrupted; the rows wait",
        fields: { table: "receipts", error: "Error: SlowDown" },
      },
    ]);
    expect(state.closed).toBe(1);
  });

  test("stops waiting on a pass the bucket never answers: the store is closed, and the reconciler's pass goes on", async () => {
    const { lines, run, state } = scene({
      done: () => new Promise<never>(() => {}) as never,
      stopAfterMs: 10,
    });

    await run();

    expect(state).toEqual({ budgets: [5_000], closed: 1, opened: 1 });
    expect(lines).toEqual([
      {
        level: "warn",
        message: "Audit export stopped waiting; the rows wait",
        fields: { waited_ms: 10 },
      },
    ]);
  });

  test("never fails the pass: settings it was not given and a pass that throws are warnings", async () => {
    const skipped = async (options: Parameters<typeof scene>[0]) => {
      const { lines, run, state } = scene(options);
      await run();
      expect(lines.map((line) => [line.level, line.message])).toEqual([
        ["warn", "Audit export skipped"],
      ]);
      return state;
    };

    expect(
      await skipped({ open: fail("S3_BUCKET is required") }),
    ).toMatchObject({ closed: 0 });
    // The store was opened, so it is closed whatever the pass did.
    expect(await skipped({ done: fail("socket hang up") })).toMatchObject({
      closed: 1,
    });
  });
});

describe("the audit export over the reconciler's settings", () => {
  const warned: string[] = [];
  const logger = {
    info: () => {},
    warn: (message: string) => {
      warned.push(message);
    },
  };
  // Never asked: no setting below reaches the database.
  const db = undefined as unknown as schema.Database;
  const s3 = {
    AWS_ACCESS_KEY_ID: "id",
    AWS_REGION: "ap-northeast-1",
    AWS_SECRET_ACCESS_KEY: randomBytes(18).toString("base64url"),
    S3_BUCKET: "claude-sessions",
  };

  test("exports nothing where the object store is off or its versions cannot be held", () => {
    expect(
      auditExportOver(
        db,
        { CHECKPOINT_OBJECT_STORE: "disabled" },
        logger,
      ).open(),
    ).toEqual({ unavailable: "CHECKPOINT_OBJECT_STORE=disabled" });
    expect(
      auditExportOver(
        db,
        { ...s3, CHECKPOINT_OBJECT_PROTECTION: "unversioned" },
        logger,
      ).open(),
    ).toEqual({
      unavailable:
        "CHECKPOINT_OBJECT_PROTECTION=unversioned: a copy there could be overwritten or deleted",
    });
  });

  test("opens a pass over a bucket whose versions are locked", () => {
    const opened = auditExportOver(
      db,
      { ...s3, CHECKPOINT_OBJECT_PROTECTION: "locked" },
      logger,
    ).open();
    if ("unavailable" in opened) throw new Error(opened.unavailable);
    expect(typeof opened.pass).toBe("function");
    opened.close();
  });

  test("refuses an object store that cannot hold a version", () => {
    expect(() =>
      auditExportPass(db, {
        get: async () => undefined,
        putImmutable: async () => ({ outcome: "created" }),
      }),
    ).toThrow("The checkpoint object store cannot hold versions");
  });
});

describe("an audit export pass over the database", () => {
  let client: PGlite;
  const db = () => drizzle(client, { schema }) as unknown as schema.Database;

  beforeEach(async () => {
    client = await migratedPGlite();
  });

  afterEach(async () => {
    await client.close();
  });

  // A value shaped like a provider key, made as the test runs.
  const shaped = `sk-${randomBytes(18).toString("hex")}`;

  /** A bucket in memory: every version stored, and whether it is held. */
  function bucket() {
    const stored = new Map<
      string,
      { body: Uint8Array; held: boolean; version: string }
    >();
    return {
      stored,
      objects: {
        async get(key: string, version?: string) {
          const found = stored.get(key);
          return found !== undefined && found.version === version
            ? found.body
            : undefined;
        },
        async hold(key: string, version: string) {
          const found = stored.get(key);
          if (found === undefined || found.version !== version) {
            throw new Error("no such version");
          }
          found.held = true;
        },
        async putImmutable(key: string, body: Uint8Array) {
          if (stored.has(key)) return { outcome: "duplicate" as const };
          const version = `v${stored.size + 1}`;
          stored.set(key, { body, held: false, version });
          return { outcome: "created" as const, version };
        },
      },
    };
  }

  const id = async (text: string, values: unknown[] = []) => {
    const { rows } = await client.query<{ id: string }>(text, values);
    const [row] = rows;
    if (row === undefined) throw new Error(`no row: ${text}`);
    return row.id;
  };
  const count = async (text: string) =>
    Number(
      (
        await client.query<{ count: string }>(
          `SELECT count(*) AS count ${text}`,
        )
      ).rows[0]?.count,
    );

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
        },
    );

  test("sends each table's marked rows as a held object under audit-log/, records it, and takes the marks down; a receipt waits a minute", async () => {
    const { decision, receipt, toolCall, workspaceId } = await rows();
    const { objects, stored } = bucket();
    const pass = auditExportPass(db(), objects);

    const done = await pass({ budgetMs: 5_000 });

    expect(done).toMatchObject({ bundles: 2, rows: 2, failed: [] });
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
      sent.map(({ lines }) => lines.map((line) => [line.table, line.id])),
    ).toEqual([
      [["authz_decisions", decision]],
      [["tool_call_audits", toolCall]],
    ]);
    expect(sent[0]?.lines[0]?.row).toMatchObject({
      id: decision,
      outcome: "deny",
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
    expect(
      (
        await client.query<{ row_id: string; table_name: string }>(
          "SELECT table_name, row_id::text AS row_id FROM audit_export_marks",
        )
      ).rows,
    ).toEqual([{ table_name: "receipts", row_id: receipt }]);

    await client.query(
      "UPDATE audit_export_marks SET marked_at = marked_at - interval '61 seconds'",
    );
    expect(await pass({ budgetMs: 5_000 })).toMatchObject({
      bundles: 1,
      rows: 1,
    });
    expect(await count("FROM audit_export_marks")).toBe(0);
    expect([...stored.keys()].at(-1)).toStartWith(
      `audit-log/${workspaceId}/receipts/`,
    );
  });

  test("rows from before the triggers are marked by the pass and sent", async () => {
    const { workspaceId } = await rows();
    // As after the migration: the rows are there and nothing marked them.
    await client.query("DELETE FROM audit_export_marks");
    const { objects, stored } = bucket();

    const done = await auditExportPass(db(), objects)({ budgetMs: 5_000 });

    expect(done).toMatchObject({ backlogMarked: 3, bundles: 2, failed: [] });
    expect(stored.size).toBe(2);
    expect(
      (
        await client.query<{ table_name: string }>(
          "SELECT table_name FROM audit_export_marks",
        )
      ).rows,
    ).toEqual([{ table_name: "receipts" }]);
    expect([...stored.keys()].every((key) => key.includes(workspaceId))).toBe(
      true,
    );
  });
});
