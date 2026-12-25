import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import type { AppRoleSession } from "../app-role.ts";
import * as schema from "../schema.ts";
import { alignAuditExportKey, readAuditExportKey } from "./audit-export-key.ts";
import {
  noteAuditExportPass,
  readAuditExportProgress,
} from "./audit-export-status.ts";
import { auditExportKeyMatches, startAuditExport } from "./audit-exports.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let folder: string;
let file: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  folder = mkdtempSync(join(tmpdir(), "audit-export-key-"));
  file = join(folder, "key");
});

afterEach(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});

const align = (create: boolean) =>
  alignAuditExportKey(client as unknown as AppRoleSession, { file, create });
const held = async () =>
  (
    await client.query<{ value: string }>(
      "SELECT value FROM werft_private.audit_export_key",
    )
  ).rows.map(({ value }) => value);
const key = () => randomBytes(32).toString("hex");

describe("the migrate step's export key", () => {
  test("puts the file's key in the database, and follows the file to a new one", async () => {
    for (const value of [key(), key()]) {
      writeFileSync(file, `${value}\n`);
      expect(await align(false)).toBe("set");
      expect(await held()).toEqual([value]);
      expect(await auditExportKeyMatches(db, value)).toBe(true);
    }
  });

  test("makes the file where it may, once, and keeps a key already there", async () => {
    expect(await align(true)).toBe("set");
    const made = readAuditExportKey(file);
    if (made === null) throw new Error("no key was made");
    expect(await held()).toEqual([made]);
    expect(await align(true)).toBe("set");
    expect(readAuditExportKey(file)).toBe(made);
  });

  test("replaces a file that holds no key, as one cut short", async () => {
    writeFileSync(file, "abc");
    expect(await align(true)).toBe("set");
    expect(await held()).toEqual([readFileSync(file, "utf8")]);
  });

  test("without a file it makes none where it may not, and leaves the database's key", async () => {
    const value = key();
    writeFileSync(file, value);
    await align(false);
    rmSync(file);
    expect(await align(false)).toBe("missing");
    expect(existsSync(file)).toBe(false);
    expect(await held()).toEqual([value]);
  });

  test("writes nothing before the migration that made the place for it", async () => {
    await client.query("DROP TABLE werft_private.audit_export_key");
    expect(await align(true)).toBe("too_early");
    expect(existsSync(file)).toBe(false);
  });

  test("after a restore, a row goes out at a version above every one from before it", async () => {
    const version = async () =>
      BigInt(
        (
          await client.query<{ version: string }>(
            "SELECT nextval('audit_export_version_seq')::text AS version",
          )
        ).rows[0]?.version ?? 0,
      );
    await align(true);
    const before = await version();
    // As a backup from before the export's first row brings it back.
    await client.query("SELECT setval('audit_export_version_seq', 1, false)");
    await align(true);
    expect(await version()).toBeGreaterThan(before);
    // It never goes back, whatever the clock says.
    const ahead = 9_000_000_000_000_000n;
    await client.query("SELECT setval('audit_export_version_seq', $1)", [
      ahead,
    ]);
    await align(true);
    expect(await version()).toBe(ahead + 1n);
  });
});

describe("how the export went", () => {
  const pass = (state: schema.AuditExportState, uploaded = false) =>
    noteAuditExportPass(db, { state, locked: true, uploaded });

  test("nothing before the first pass", async () => {
    expect(await readAuditExportProgress(db)).toEqual({
      last: null,
      waitingRows: 0,
      oldestWaitingAt: null,
      readingEarlierRows: false,
    });
  });

  test("a state keeps the time it began, and the last upload stays through passes that sent nothing", async () => {
    await pass("running", true);
    const { last: first } = await readAuditExportProgress(db);
    if (!first?.uploadedAt) throw new Error("no upload noted");
    await Bun.sleep(2);
    await pass("object_store_failed");
    const { last: failed } = await readAuditExportProgress(db);
    if (failed === null) throw new Error("no pass noted");
    expect(failed.state).toBe("object_store_failed");
    expect(failed.stateSince.getTime()).toBeGreaterThan(
      first.stateSince.getTime(),
    );
    expect(failed.uploadedAt).toEqual(first.uploadedAt);
    await Bun.sleep(2);
    const { stateSince } = await pass("object_store_failed");
    expect(stateSince).toEqual(failed.stateSince);
    const { last: again } = await readAuditExportProgress(db);
    expect(again?.checkedAt.getTime()).toBeGreaterThan(
      failed.checkedAt.getTime(),
    );
  });

  test("counts the rows waiting and says while rows from before are still to be read", async () => {
    await startAuditExport(db);
    await client.query(
      "INSERT INTO receipts (id, owner_id, operation, target_ref) VALUES (gen_random_uuid(), 'owner', 'set_audit_retention', '{}'), (gen_random_uuid(), 'owner', 'set_audit_retention', '{}')",
    );
    const progress = await readAuditExportProgress(db);
    expect(progress).toMatchObject({
      waitingRows: 2,
      readingEarlierRows: true,
    });
    expect(progress.oldestWaitingAt).toBeInstanceOf(Date);
    await client.query("UPDATE audit_export_backfills SET done_at = now()");
    expect((await readAuditExportProgress(db)).readingEarlierRows).toBe(false);
  });
});
