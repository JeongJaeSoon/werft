import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { breathe, REDACTED, redactValue } from "@werft-ai/system";

/**
 * Audit rows copied to the checkpoint bucket, one gzip JSON Lines object per
 * bundle under `audit-log/`: outside the `sessions/<id>/` prefix a worker's
 * object route is confined to, and outside what checkpoint collection and a
 * session's purge list, so neither a worker nor a cleanup reaches one. The
 * database stays the record and the bucket a copy that follows it: nothing
 * that writes an audit row waits on the bucket.
 *
 * A bundle's marks come down only after its object was stored, held where the
 * bucket can hold one, read back and found to be what was written. Whatever
 * fails before that leaves the marks up, and a later pass sends the rows
 * again: a row may be in the bucket more than once, never missing. The same
 * rows make the same key, so sending them again adds no object. Nothing here
 * deletes one.
 */
export const AUDIT_LOG_PREFIX = "audit-log/";

/**
 * How long the export may miss its key, or hold another than the database's,
 * before that is a problem: an upgrade replaces both, and the file reaches a
 * running container some minutes after the database.
 */
export const AUDIT_EXPORT_KEY_GRACE_MS = 10 * 60_000;

// A bundle's size, as the session event archive takes its chunks.
const BUNDLE_ROWS = 1000;
const BUNDLE_BYTES = 8 * 1024 * 1024;
// Rows from before the export started that one pass marks, a table.
const BACKLOG_ROWS = 5000;
// The version of an object in a bucket that keeps none, as S3 names it.
const UNVERSIONED = "null";

export type AuditBundleRow = {
  id: string;
  /** The row's mark when it was read, as the database's digits. */
  version: string;
  /** When the row is dated: UTC, with every microsecond. */
  at: string;
  /** One JSON object, as the database printed it. */
  line: string;
};

/** What the export needs of the database. */
export type AuditExportStore<Table extends string = string> = {
  /** The next bundle of a table, of one workspace; null when none is due. */
  pick(input: {
    table: Table;
    settledForMs: number;
    maxRows: number;
    maxBytes: number;
  }): Promise<{ workspaceId: string | null; rows: AuditBundleRow[] } | null>;
  /**
   * Records the object and takes down the marks still at these versions.
   * "key_differs" when the database does not take this process's export key.
   */
  confirm(input: {
    table: Table;
    workspaceId: string | null;
    objectKey: string;
    versionId: string;
    sha256: string;
    rows: readonly Pick<AuditBundleRow, "id" | "version" | "at">[];
  }): Promise<number | null | "key_differs">;
  /** Marks the next rows from before the export started. */
  markBacklog(input: {
    table: Table;
    maxRows: number;
  }): Promise<{ marked: number; done: boolean }>;
};

/** What the export needs of the checkpoint object store. */
export type AuditExportObjects = {
  putImmutable(
    key: string,
    body: Uint8Array,
  ): Promise<{
    outcome: "created" | "duplicate" | "conflict";
    version?: string;
  }>;
  /** Absent for a bucket that keeps no versions, so can hold none. */
  hold?(key: string, version: string): Promise<void>;
  get(key: string, version?: string): Promise<Uint8Array | undefined>;
};

export type AuditExportSource<Table extends string = string> = {
  name: Table;
  /**
   * How long a mark waits before its row is taken: a table whose rows change
   * after they are written goes out once they rest.
   */
  settledForMs: number;
};

export type AuditExportPass = {
  bundles: number;
  rows: number;
  /** Of the objects as stored. */
  bytes: number;
  backlogMarked: number;
  /**
   * What ended the pass before its budget: the object store failed, which
   * the next table would meet too, or the key is not the database's.
   */
  stopped: "object_store_failed" | "key_differs" | null;
  /** A table stops at its first failure; its marks wait for the next pass. */
  failed: { table: string; error: unknown }[];
};

const sha256 = (body: Uint8Array) =>
  createHash("sha256").update(body).digest("hex");

/**
 * Where a bundle goes: by workspace (`_installation` for rows of none), table
 * and the UTC day and time of its first row, then the start of the object's
 * own digest, which tells bundles of one first row apart.
 */
export function auditObjectKey(input: {
  table: string;
  workspaceId: string | null;
  firstAt: string;
  sha256: string;
}): string {
  const { firstAt } = input;
  return `${AUDIT_LOG_PREFIX}${input.workspaceId ?? "_installation"}/${input.table}/${firstAt.slice(0, 10)}/${firstAt.replace(/[-:]/g, "")}-${input.sha256.slice(0, 16)}.jsonl.gz`;
}

const WHITESPACE = /[ \t\n\r]*/y;
const SCALAR = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

/**
 * An audit line as the platform's redaction shows it (`redactValue`: what
 * logs and telemetry go through), written from the line's own text. A
 * string is the redacted one; a number, true, false or null is copied as the
 * line has it, so a number no JavaScript number holds keeps the digits the
 * database printed. No rule of its own: what is hidden is what `redactValue`
 * hides.
 */
export function redactAuditLine(line: string): string {
  let at = 0;
  const next = (): string => {
    WHITESPACE.lastIndex = at;
    WHITESPACE.test(line);
    at = WHITESPACE.lastIndex;
    return line[at] ?? "";
  };
  const take = (pattern: RegExp): string => {
    next();
    pattern.lastIndex = at;
    const found = pattern.exec(line);
    if (found === null) throw new Error(`An audit line is not JSON at ${at}`);
    at = pattern.lastIndex;
    return found[0];
  };
  const expect = (char: string): void => {
    if (next() !== char) throw new Error(`An audit line is not JSON at ${at}`);
    at += 1;
  };
  // By hand: a pattern repeated over a text of megabytes runs out of stack.
  const takeString = (): string => {
    expect('"');
    const from = at - 1;
    while (at < line.length && line[at] !== '"') {
      at += line[at] === "\\" ? 2 : 1;
    }
    expect('"');
    return line.slice(from, at);
  };
  /** Passes over the value at the cursor. */
  const skip = (): void => {
    const char = next();
    if (char === '"') {
      takeString();
    } else if (char === "{" || char === "[") {
      const close = char === "{" ? "}" : "]";
      at += 1;
      for (let count = 0; next() !== close; count += 1) {
        if (count > 0) expect(",");
        if (char === "{") {
          takeString();
          expect(":");
        }
        skip();
      }
      at += 1;
    } else {
      take(SCALAR);
    }
  };
  /** Writes the value at the cursor as `shown`, what redaction made of it. */
  const write = (shown: unknown): string => {
    const char = next();
    if (typeof shown === "string") {
      skip();
      return JSON.stringify(shown);
    }
    // Redaction keeps a value's shape or puts one string in its place. Where
    // what it made is neither (it loses a member named `__proto__`), the
    // value is withheld rather than written as it was.
    const kept =
      char === "{"
        ? shown !== null && typeof shown === "object" && !Array.isArray(shown)
        : char === "["
          ? Array.isArray(shown)
          : char !== '"';
    if (!kept) {
      skip();
      return JSON.stringify(REDACTED);
    }
    if (char === "{") {
      at += 1;
      const members: string[] = [];
      const fields = shown as Record<string, unknown>;
      while (next() !== "}") {
        if (members.length > 0) expect(",");
        const name = takeString();
        expect(":");
        members.push(`${name}:${write(fields[JSON.parse(name) as string])}`);
      }
      at += 1;
      return `{${members.join(",")}}`;
    }
    if (char === "[") {
      at += 1;
      const items: string[] = [];
      const list = shown as unknown[];
      while (next() !== "]") {
        if (items.length > 0) expect(",");
        items.push(write(list[items.length]));
      }
      at += 1;
      return `[${items.join(",")}]`;
    }
    return take(SCALAR);
  };
  const written = write(redactValue(JSON.parse(line) as unknown));
  if (next() !== "") throw new Error(`An audit line is not JSON at ${at}`);
  return written;
}

export function encodeAuditBundle(lines: readonly string[]): Uint8Array {
  return gzipSync(Buffer.from(`${lines.join("\n")}\n`, "utf8"));
}

export function decodeAuditBundle(body: Uint8Array): string[] {
  return gunzipSync(body)
    .toString("utf8")
    .split("\n")
    .filter((line) => line !== "");
}

export function createAuditExporter<Table extends string>(deps: {
  store: AuditExportStore<Table>;
  objects: AuditExportObjects;
  tables: readonly AuditExportSource<Table>[];
  now?: () => number;
}) {
  const { store, objects } = deps;
  const now = deps.now ?? Date.now;

  /** Stores the bundle and answers its version once it reads back as sent. */
  async function upload(
    key: string,
    body: Uint8Array,
    digest: string,
  ): Promise<string> {
    // "duplicate" is this same bundle, left by a pass that stopped before it
    // confirmed.
    const put = await objects.putImmutable(key, body);
    if (put.outcome === "conflict") {
      throw new Error(`Audit export object ${key} holds something else`);
    }
    if (objects.hold !== undefined) {
      if (put.version === undefined) {
        throw new Error(`Audit export object ${key} was stored unversioned`);
      }
      await objects.hold(key, put.version);
    }
    const back = await objects.get(key, put.version);
    if (back === undefined || sha256(back) !== digest) {
      throw new Error(
        `Audit export object ${key} does not read back as written`,
      );
    }
    return put.version ?? UNVERSIONED;
  }

  /** One bundle of a table, to the bucket and confirmed; null when none is due. */
  async function exportBundle(
    table: AuditExportSource<Table>,
  ): Promise<
    | { rows: number; bytes: number; cleared: number }
    | { stopped: "key_differs" }
    | { stopped: "object_store_failed"; error: unknown }
    | null
  > {
    const bundle = await store.pick({
      table: table.name,
      settledForMs: table.settledForMs,
      maxRows: BUNDLE_ROWS,
      maxBytes: BUNDLE_BYTES,
    });
    const first = bundle?.rows[0];
    if (bundle === null || first === undefined) return null;
    const lines: string[] = [];
    for (const { line } of bundle.rows) {
      lines.push(redactAuditLine(line));
      await breathe();
    }
    const body = encodeAuditBundle(lines);
    // Of the bytes sent, so of the redacted lines.
    const digest = sha256(body);
    const key = auditObjectKey({
      table: table.name,
      workspaceId: bundle.workspaceId,
      firstAt: first.at,
      sha256: digest,
    });
    let versionId: string;
    try {
      versionId = await upload(key, body, digest);
    } catch (error) {
      return { stopped: "object_store_failed", error };
    }
    const cleared = await store.confirm({
      table: table.name,
      workspaceId: bundle.workspaceId,
      objectKey: key,
      versionId,
      sha256: digest,
      rows: bundle.rows.map(({ id, version, at }) => ({ id, version, at })),
    });
    if (cleared === "key_differs") return { stopped: cleared };
    return {
      rows: lines.length,
      bytes: body.byteLength,
      cleared: cleared ?? 0,
    };
  }

  return {
    /**
     * One pass: a page of each table's rows from before the start, then
     * bundles, a table in turn, until nothing is due or `budgetMs` has run
     * out. The budget is looked at before each bundle, not within one. A
     * failure never throws from here: one of the database leaves its table
     * for the next pass, one of the object store ends this pass.
     */
    async pass(input: { budgetMs: number }): Promise<AuditExportPass> {
      const deadline = now() + input.budgetMs;
      const totals: AuditExportPass = {
        bundles: 0,
        rows: 0,
        bytes: 0,
        backlogMarked: 0,
        stopped: null,
        failed: [],
      };
      for (const table of deps.tables) {
        if (now() >= deadline) break;
        try {
          const { marked } = await store.markBacklog({
            table: table.name,
            maxRows: BACKLOG_ROWS,
          });
          totals.backlogMarked += marked;
        } catch (error) {
          totals.failed.push({ table: table.name, error });
        }
      }
      let due = [...deps.tables];
      while (due.length > 0 && now() < deadline) {
        const more: AuditExportSource<Table>[] = [];
        for (const table of due) {
          if (now() >= deadline) break;
          try {
            const sent = await exportBundle(table);
            if (sent === null) continue;
            if ("stopped" in sent) {
              totals.stopped = sent.stopped;
              if (sent.stopped === "object_store_failed") {
                totals.failed.push({ table: table.name, error: sent.error });
              }
              return totals;
            }
            totals.bundles += 1;
            totals.rows += sent.rows;
            totals.bytes += sent.bytes;
            // A bundle that took no mark down had every row written again
            // meanwhile; taking the table again now would only send them
            // again while they are still being written.
            if (sent.cleared > 0) more.push(table);
          } catch (error) {
            totals.failed.push({ table: table.name, error });
          }
        }
        due = more;
      }
      return totals;
    },
  };
}
