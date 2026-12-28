import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { inOneLimit, type SearchThread } from "@werft-ai/system";
import {
  slowToSearch,
  unsaid,
  whileChecksFail,
} from "@werft-ai/testkit/secret-shapes";
import {
  type AuditBundleRow,
  type AuditExportObjects,
  type AuditExportStore,
  auditObjectKey,
  createAuditExporter,
  decodeAuditBundle,
  encodeAuditBundle,
  redactAuditLine,
} from "./audit-export.ts";

// A value shaped like a provider key, made as the test runs.
const shaped = `sk-${randomBytes(18).toString("hex")}`;

type Marked = AuditBundleRow & { workspaceId: string | null };

const WORKSPACE = "0b0e7f0a-52a5-4c6e-9d0e-3f6f3c0f9a11";
const OTHER_WORKSPACE = "7c1d1c3e-8a55-4f0b-b8a4-0a4b7c1f2e22";

const marked = (
  id: string,
  options: {
    at?: string;
    row?: string;
    version?: string;
    workspaceId?: string | null;
  } = {},
): Marked => ({
  id,
  version: options.version ?? "7",
  at: options.at ?? "2026-12-17T03:04:05.000006Z",
  line: `{"id" : "${id}", "version" : ${options.version ?? "7"}, "row" : ${options.row ?? `{"id": "${id}"}`}}`,
  workspaceId:
    options.workspaceId === undefined ? WORKSPACE : options.workspaceId,
});

type PutResult = Awaited<ReturnType<AuditExportObjects["putImmutable"]>>;

/**
 * A database's marks and a bucket, in memory. `events` is what was asked of
 * either, in order. An event named in `fail` throws the next time it is
 * asked, once.
 */
function scene(
  tables: Record<string, Marked[]>,
  {
    versioned = true,
    thread,
  }: { versioned?: boolean; thread?: SearchThread } = {},
) {
  const events: string[] = [];
  const fail: string[] = [];
  const asked = (event: string) => {
    events.push(event);
    const at = fail.indexOf(event);
    if (at < 0) return;
    fail.splice(at, 1);
    throw new Error(`${event} failed`);
  };
  const stored = new Map<
    string,
    { body: Uint8Array; held: boolean; version: string }
  >();
  const confirmed: Parameters<AuditExportStore["confirm"]>[0][] = [];
  const picks: Parameters<AuditExportStore["pick"]>[0][] = [];
  const backlog: Record<string, number> = {};
  const state = {
    clock: 0,
    /** What the clock moves by at each upload. */
    uploadTakesMs: 0,
    beforeConfirm: undefined as (() => void) | undefined,
    keyDiffers: false,
    put: undefined as PutResult | undefined,
    readBack: undefined as
      | ((written: Uint8Array) => Uint8Array | undefined)
      | undefined,
  };

  const store: AuditExportStore = {
    async pick(input) {
      asked(`pick ${input.table}`);
      picks.push(input);
      const due = (tables[input.table] ?? []).filter(
        (row) => !input.except.includes(row.id),
      );
      const [first] = due;
      if (first === undefined) return null;
      return {
        workspaceId: first.workspaceId,
        rows: due
          .filter((row) => row.workspaceId === first.workspaceId)
          .slice(0, input.maxRows)
          .map(({ workspaceId: _, ...row }) => row),
      };
    },
    async confirm(input) {
      state.beforeConfirm?.();
      asked(`confirm ${input.table}`);
      if (state.keyDiffers) return "key_differs";
      confirmed.push(input);
      const before = tables[input.table] ?? [];
      const left = before.filter(
        (row) =>
          !input.rows.some(
            (sent) => sent.id === row.id && sent.version === row.version,
          ),
      );
      tables[input.table] = left;
      return before.length - left.length;
    },
    async markBacklog(input) {
      asked(`backlog ${input.table}`);
      return { marked: backlog[input.table] ?? 0, done: true };
    },
  };
  const objects: AuditExportObjects = {
    async putImmutable(key, body) {
      asked("put");
      state.clock += state.uploadTakesMs;
      if (state.put !== undefined) return state.put;
      const there = stored.get(key);
      if (there !== undefined) {
        return { outcome: "duplicate", version: there.version };
      }
      const version = `v${stored.size + 1}`;
      stored.set(key, { body, held: false, version });
      return versioned
        ? { outcome: "created", version }
        : { outcome: "created" };
    },
    ...(versioned
      ? {
          async hold(key: string, version: string) {
            asked("hold");
            const found = stored.get(key);
            if (found === undefined || found.version !== version) {
              throw new Error("no such version");
            }
            found.held = true;
          },
        }
      : {}),
    async get(key, version) {
      asked("get");
      const found = stored.get(key);
      if (found === undefined) return undefined;
      if (version !== (versioned ? found.version : undefined)) return undefined;
      return state.readBack === undefined
        ? found.body
        : state.readBack(found.body);
    },
  };
  const exporter = createAuditExporter({
    store,
    objects,
    tables: Object.keys(tables).map((name) => ({
      name,
      settledForMs: name === "receipts" ? 60_000 : 0,
    })),
    now: () => state.clock,
    ...(thread === undefined ? {} : { thread }),
  });
  return {
    backlog,
    confirmed,
    events,
    fail,
    pass: (budgetMs = 5_000) => exporter.pass({ budgetMs }),
    picks,
    state,
    stored,
    tables,
  };
}

const idsIn = (body: Uint8Array) =>
  decodeAuditBundle(body).map(
    (line) => (JSON.parse(line) as { id: string }).id,
  );

const idsMarked = (rows: Marked[] | undefined) => rows?.map((row) => row.id);

describe("the export of marked audit rows to the bucket", () => {
  test("an object unzips to the rows picked, in their order, is held, and is recorded with its key, version and digest before the marks come down", async () => {
    const { confirmed, events, pass, stored, tables } = scene({
      authz_decisions: [
        marked("a", { at: "2026-12-17T03:04:05.000006Z" }),
        marked("b", { at: "2026-12-17T03:04:05.000007Z", version: "9" }),
      ],
    });

    const done = await pass();

    const [[key, object] = []] = [...stored];
    if (key === undefined || object === undefined) throw new Error("no object");
    expect(key).toMatch(
      new RegExp(
        `^audit-log/${WORKSPACE}/authz_decisions/2026-12-17/20261217T030405\\.000006Z-[0-9a-f]{16}\\.jsonl\\.gz$`,
      ),
    );
    expect(idsIn(object.body)).toEqual(["a", "b"]);
    expect(object.held).toBe(true);
    expect(confirmed).toEqual([
      {
        table: "authz_decisions",
        workspaceId: WORKSPACE,
        objectKey: key,
        versionId: object.version,
        sha256: createHash("sha256").update(object.body).digest("hex"),
        rows: [
          { id: "a", version: "7", at: "2026-12-17T03:04:05.000006Z" },
          { id: "b", version: "9", at: "2026-12-17T03:04:05.000007Z" },
        ],
      },
    ]);
    expect(tables.authz_decisions).toEqual([]);
    expect(done).toEqual({
      bundles: 1,
      rows: 2,
      bytes: object.body.byteLength,
      backlogMarked: 0,
      stopped: null,
      failed: [],
    });
    // The marks come down last: whatever stops before that leaves them up.
    expect(events).toEqual([
      "backlog authz_decisions",
      "pick authz_decisions",
      "put",
      "hold",
      "get",
      "confirm authz_decisions",
      "pick authz_decisions",
    ]);
  });

  test("a host, a justification and an error shaped like a secret go out redacted; numbers and times go out as the database printed them", async () => {
    const { pass, stored } = scene({
      egress_denials: [
        marked("a", {
          row: `{"host": "${shaped}.example.com", "justification": "see https://user:${shaped}@example.com/x", "error": "the upstream answered ${shaped}", "port": 443, "turn_id": 9007199254740993, "cost": 1.50, "created_at": "2026-12-17T03:04:05.000006+00:00"}`,
        }),
      ],
    });

    await pass();

    const [object] = [...stored.values()];
    if (object === undefined) throw new Error("no object");
    const [line] = decodeAuditBundle(object.body);
    expect(line).not.toContain(shaped);
    expect(line).toBe(
      `{"id":"a","version":7,"row":{"host":"[REDACTED].example.com","justification":"see https://[REDACTED]@example.com/x","error":"the upstream answered [REDACTED]","port":443,"turn_id":9007199254740993,"cost":1.50,"created_at":"2026-12-17T03:04:05.000006+00:00"}}`,
    );
  });

  test("an upload that fails leaves the marks up, and the next pass sends the same rows and takes them down", async () => {
    const { confirmed, fail, pass, stored, tables } = scene({
      authz_decisions: [marked("a"), marked("b")],
    });
    fail.push("put");

    const first = await pass();

    expect(first).toMatchObject({
      bundles: 0,
      rows: 0,
      stopped: "object_store_failed",
    });
    expect(first.failed.map(({ table }) => table)).toEqual(["authz_decisions"]);
    expect(String(first.failed[0]?.error)).toBe("Error: put failed");
    expect(stored.size).toBe(0);
    expect(confirmed).toEqual([]);
    expect(idsMarked(tables.authz_decisions)).toEqual(["a", "b"]);

    const second = await pass();

    expect(second).toMatchObject({ bundles: 1, rows: 2, failed: [] });
    expect(tables.authz_decisions).toEqual([]);
    const [object] = [...stored.values()];
    if (object === undefined) throw new Error("no object");
    expect(idsIn(object.body)).toEqual(["a", "b"]);
  });

  test.each([
    ["is gone", () => undefined],
    ["holds other rows", () => encodeAuditBundle([`{"id":"x"}`, `{"id":"y"}`])],
    ["is cut short", (written: Uint8Array) => written.slice(0, 12)],
  ])(
    "an object that %s when read back is not confirmed: the marks stay up",
    async (_, readBack) => {
      const { confirmed, events, pass, state, tables } = scene({
        authz_decisions: [marked("a"), marked("b")],
      });
      state.readBack = readBack;

      const done = await pass();

      expect(done.bundles).toBe(0);
      expect(done.failed.map(({ table }) => table)).toEqual([
        "authz_decisions",
      ]);
      expect(String(done.failed[0]?.error)).toContain(
        "does not read back as written",
      );
      expect(confirmed).toEqual([]);
      expect(events).not.toContain("confirm authz_decisions");
      expect(idsMarked(tables.authz_decisions)).toEqual(["a", "b"]);
    },
  );

  test("an object whose version could not be held is not confirmed", async () => {
    const { confirmed, events, fail, pass, tables } = scene({
      authz_decisions: [marked("a")],
    });
    fail.push("hold");

    const done = await pass();

    expect(done.failed.map(({ table }) => table)).toEqual(["authz_decisions"]);
    expect(confirmed).toEqual([]);
    expect(events).toEqual([
      "backlog authz_decisions",
      "pick authz_decisions",
      "put",
      "hold",
    ]);
    expect(idsMarked(tables.authz_decisions)).toEqual(["a"]);
  });

  test.each<[string, PutResult]>([
    ["met other bytes under its key", { outcome: "conflict" }],
    ["was stored without a version", { outcome: "created" }],
  ])("an upload that %s is neither held nor confirmed", async (_, put) => {
    const { confirmed, events, pass, state, tables } = scene({
      authz_decisions: [marked("a")],
    });
    state.put = put;

    const done = await pass();

    expect(done.failed.map(({ table }) => table)).toEqual(["authz_decisions"]);
    expect(confirmed).toEqual([]);
    expect(events).toEqual([
      "backlog authz_decisions",
      "pick authz_decisions",
      "put",
    ]);
    expect(idsMarked(tables.authz_decisions)).toEqual(["a"]);
  });

  test("a bucket that keeps no versions is read back and confirmed as version null, with nothing held", async () => {
    const { confirmed, events, pass, stored, tables } = scene(
      { authz_decisions: [marked("a")] },
      { versioned: false },
    );

    expect(await pass()).toMatchObject({ bundles: 1, stopped: null });

    expect(events).not.toContain("hold");
    expect(events).toContain("get");
    expect(confirmed.map(({ versionId }) => versionId)).toEqual(["null"]);
    expect([...stored.values()].map(({ held }) => held)).toEqual([false]);
    expect(tables.authz_decisions).toEqual([]);
  });

  test("an object store that fails ends the pass: no other table is tried", async () => {
    const { events, fail, pass, tables } = scene({
      authz_decisions: [marked("a")],
      tool_call_audits: [marked("b")],
    });
    fail.push("put");

    expect(await pass()).toMatchObject({
      bundles: 0,
      stopped: "object_store_failed",
    });

    expect(events).not.toContain("pick tool_call_audits");
    expect(idsMarked(tables.tool_call_audits)).toEqual(["b"]);
  });

  test("a database that does not take the key ends the pass and keeps every mark", async () => {
    const { events, pass, state, tables } = scene({
      authz_decisions: [marked("a")],
      tool_call_audits: [marked("b")],
    });
    state.keyDiffers = true;

    expect(await pass()).toMatchObject({
      bundles: 0,
      stopped: "key_differs",
      failed: [],
    });

    expect(events).not.toContain("pick tool_call_audits");
    expect(idsMarked(tables.authz_decisions)).toEqual(["a"]);
    expect(idsMarked(tables.tool_call_audits)).toEqual(["b"]);
  });

  test("a pass that stopped before it confirmed: the next one finds the same rows' object there and confirms it, so no object is added and no row is missing", async () => {
    const { confirmed, fail, pass, stored, tables } = scene({
      authz_decisions: [marked("a"), marked("b")],
    });
    fail.push("confirm authz_decisions");

    const first = await pass();

    expect(first.failed.map(({ table }) => table)).toEqual(["authz_decisions"]);
    expect(stored.size).toBe(1);
    expect(idsMarked(tables.authz_decisions)).toEqual(["a", "b"]);

    const second = await pass();

    expect(second).toMatchObject({ bundles: 1, rows: 2, failed: [] });
    expect([...stored.values()].map((object) => idsIn(object.body))).toEqual([
      ["a", "b"],
    ]);
    expect(confirmed.map((bundle) => bundle.objectKey)).toEqual([
      ...stored.keys(),
    ]);
    expect(tables.authz_decisions).toEqual([]);
  });

  test("no bundle starts once the budget is spent, and what is left stays marked", async () => {
    const { pass, state, stored, tables } = scene({
      authz_decisions: [
        marked("a"),
        marked("b", { workspaceId: OTHER_WORKSPACE }),
        marked("c", { workspaceId: null }),
      ],
    });
    state.uploadTakesMs = 3_000;

    const done = await pass(5_000);

    // Started at 0 ms and 3,000 ms; at 6,000 ms the budget is behind.
    expect(done).toMatchObject({ bundles: 2, rows: 2, failed: [] });
    expect(stored.size).toBe(2);
    expect(idsMarked(tables.authz_decisions)).toEqual(["c"]);
  });

  test("a pass given no time asks nothing of the database or the bucket", async () => {
    const { events, pass } = scene({ authz_decisions: [marked("a")] });

    expect(await pass(0)).toEqual({
      bundles: 0,
      rows: 0,
      bytes: 0,
      backlogMarked: 0,
      stopped: null,
      failed: [],
    });
    expect(events).toEqual([]);
  });

  test("a table that fails waits for the next pass while the others go on, a table in turn", async () => {
    const { events, fail, pass, tables } = scene({
      receipts: [marked("r")],
      authz_decisions: [
        marked("a"),
        marked("b", { workspaceId: OTHER_WORKSPACE }),
      ],
    });
    fail.push("pick receipts");

    const done = await pass();

    expect(done).toMatchObject({ bundles: 2, rows: 2 });
    expect(done.failed.map(({ table }) => table)).toEqual(["receipts"]);
    expect(events.filter((event) => event.startsWith("pick"))).toEqual([
      "pick receipts",
      "pick authz_decisions",
      "pick authz_decisions",
      "pick authz_decisions",
    ]);
    expect(idsMarked(tables.receipts)).toEqual(["r"]);
    expect(tables.authz_decisions).toEqual([]);
  });

  test("a bundle is of one workspace; rows of none go under _installation", async () => {
    const { pass, stored } = scene({
      tool_call_audits: [
        marked("a"),
        marked("b", { workspaceId: null }),
        marked("c"),
      ],
    });

    await pass();

    expect(
      [...stored].map(([key, object]) => [
        key.split("/").slice(0, 3).join("/"),
        idsIn(object.body),
      ]),
    ).toEqual([
      [`audit-log/${WORKSPACE}/tool_call_audits`, ["a", "c"]],
      ["audit-log/_installation/tool_call_audits", ["b"]],
    ]);
  });

  test("a table is picked with its own wait and the bundle's limits", async () => {
    const { pass, picks } = scene({ receipts: [], authz_decisions: [] });

    await pass();

    expect(picks).toEqual([
      {
        table: "receipts",
        settledForMs: 60_000,
        maxRows: 1000,
        maxBytes: 8 * 1024 * 1024,
        except: [],
      },
      {
        table: "authz_decisions",
        settledForMs: 0,
        maxRows: 1000,
        maxBytes: 8 * 1024 * 1024,
        except: [],
      },
    ]);
  });

  test("rows this thread has no time to check go out whole all the same, their secrets hidden", async () => {
    const { pass, stored, tables } = scene({
      receipts: [
        marked("a", { row: `{"note": "all is well"}` }),
        marked("b", { row: `{"note": "sent ${shaped} now"}` }),
      ],
    });

    const done = await whileChecksFail(() => pass());

    expect(done).toMatchObject({ bundles: 2, rows: 2, failed: [] });
    expect(tables.receipts).toEqual([]);
    const lines = [...stored.values()].flatMap(({ body }) =>
      decodeAuditBundle(body).map((line) => unsaid(line, shaped)),
    );
    expect(lines.sort()).toEqual([
      `{"id":"a","version":7,"row":{"note":"all is well"}}`,
      `{"id":"b","version":7,"row":{"note":"sent [REDACTED] now"}}`,
    ]);
  });

  test("a row whose check is not finished is not sent, is told, holds up no other row and goes out in a later pass", async () => {
    const state = { answers: false, runs: 0 };
    const { pass, stored, tables } = scene(
      {
        receipts: [
          marked("slow", {
            row: JSON.stringify({ note: slowToSearch(120_000) }),
          }),
          marked("a"),
          marked("b", { workspaceId: OTHER_WORKSPACE }),
        ],
      },
      {
        thread: {
          run: async ({ queries }) => {
            state.runs += 1;
            return state.answers
              ? { answer: { found: queries.map(() => []) } }
              : { unanswered: "timeout" };
          },
        },
      },
    );
    const sent = () =>
      [...stored.values()].map(({ body }) => idsIn(body).join());

    const first = await pass();

    expect(first).toMatchObject({ bundles: 2, rows: 2, stopped: null });
    expect(first.failed).toMatchObject([
      { table: "receipts", error: { code: "TIME_LIMIT" } },
    ]);
    expect(sent()).toEqual(["a", "b"]);
    expect(idsMarked(tables.receipts)).toEqual(["slow"]);
    expect(state.runs).toBe(1);

    state.answers = true;
    const second = await pass();

    expect(second).toMatchObject({ bundles: 1, rows: 1, failed: [] });
    expect(sent()).toEqual(["a", "b", "slow"]);
    expect(tables.receipts).toEqual([]);
  });

  test("once the budget is spent one such row is still tried, and the others wait", async () => {
    let runs = 0;
    const held = scene(
      { receipts: [marked("a"), marked("b"), marked("c")] },
      {
        thread: {
          run: async () => {
            runs += 1;
            held.state.clock += 5_000;
            return { unanswered: "timeout" };
          },
        },
      },
    );

    const done = await whileChecksFail(() => held.pass());

    expect(runs).toBe(1);
    expect(done).toMatchObject({ bundles: 0, rows: 0 });
    expect(done.failed).toHaveLength(1);
    expect(held.stored.size).toBe(0);
    expect(idsMarked(held.tables.receipts)).toEqual(["a", "b", "c"]);
  });

  test("each table's rows from before its trigger are marked a page a pass, and a table whose page fails is still exported", async () => {
    const { backlog, events, fail, pass, tables } = scene({
      receipts: [marked("r")],
      authz_decisions: [],
    });
    backlog.authz_decisions = 1000;
    fail.push("backlog receipts");

    const done = await pass();

    expect(done).toMatchObject({ backlogMarked: 1000, bundles: 1 });
    expect(done.failed.map(({ table }) => table)).toEqual(["receipts"]);
    expect(events.slice(0, 2)).toEqual([
      "backlog receipts",
      "backlog authz_decisions",
    ]);
    expect(tables.receipts).toEqual([]);
  });

  test("a bundle whose rows were all written again before it was confirmed is not taken again in the same pass", async () => {
    const { events, pass, state, stored, tables } = scene({
      receipts: [marked("r")],
    });
    state.beforeConfirm = () => {
      tables.receipts = [marked("r", { version: "8" })];
      state.beforeConfirm = undefined;
    };

    const first = await pass();

    expect(first).toMatchObject({ bundles: 1, rows: 1, failed: [] });
    expect(events.filter((event) => event === "pick receipts")).toHaveLength(1);
    expect(tables.receipts?.map((row) => row.version)).toEqual(["8"]);

    await pass();

    expect(tables.receipts).toEqual([]);
    expect(
      [...stored.values()].map(
        (object) =>
          (
            JSON.parse(decodeAuditBundle(object.body)[0] ?? "") as {
              version: number;
            }
          ).version,
      ),
    ).toEqual([7, 8]);
  });

  test("a line that is not JSON fails its table and sends nothing", async () => {
    const { events, pass, stored, tables } = scene({
      authz_decisions: [marked("a", { row: `{"a": }` })],
    });

    const done = await pass();

    expect(done.failed.map(({ table }) => table)).toEqual(["authz_decisions"]);
    expect(events).not.toContain("put");
    expect(stored.size).toBe(0);
    expect(idsMarked(tables.authz_decisions)).toEqual(["a"]);
  });
});

describe("where an audit bundle goes", () => {
  test("by workspace, table, and the UTC day and time of its first row", () => {
    expect(
      auditObjectKey({
        table: "receipts",
        workspaceId: WORKSPACE,
        firstAt: "2026-12-31T23:59:59.999999Z",
        sha256: `00112233aabbccdd${"0".repeat(48)}`,
      }),
    ).toBe(
      `audit-log/${WORKSPACE}/receipts/2026-12-31/20261231T235959.999999Z-00112233aabbccdd.jsonl.gz`,
    );
    expect(
      auditObjectKey({
        table: "egress_denials",
        workspaceId: null,
        firstAt: "2027-01-01T00:00:00.000000Z",
        sha256: `ffeeddcc00112233${"0".repeat(48)}`,
      }),
    ).toBe(
      "audit-log/_installation/egress_denials/2027-01-01/20270101T000000.000000Z-ffeeddcc00112233.jsonl.gz",
    );
  });
});

describe("an audit line as it goes out", () => {
  test("numbers keep the digits they were printed with; strings go through the redaction rules", () => {
    const line = `{"table" : "receipts", "id" : "x", "version" : 9007199254740993, "row" : {"a": 1.50, "b": 1e3, "c": -0.0, "d": true, "e": null, "host": "${shaped}.example.com", "note": "see https://user:pw@example.com/x", "n": [1, 2.0, {"deep": 12345678901234567890}]}}`;
    expect(redactAuditLine(line)).toBe(
      `{"table":"receipts","id":"x","version":9007199254740993,"row":{"a":1.50,"b":1e3,"c":-0.0,"d":true,"e":null,"host":"[REDACTED].example.com","note":"see https://[REDACTED]@example.com/x","n":[1,2.0,{"deep":12345678901234567890}]}}`,
    );
  });

  test("a value under a key named for a secret goes out redacted whole, unless it is a number, true, false or null", () => {
    expect(
      redactAuditLine(
        `{"row": {"api_key": "abc", "token": {"x": 1, "y": [1, "z"]}, "input_tokens": 345, "password": null, "ok": "fine"}}`,
      ),
    ).toBe(
      `{"row":{"api_key":"[REDACTED]","token":"[REDACTED]","input_tokens":345,"password":null,"ok":"fine"}}`,
    );
  });

  test("escapes, other scripts, empty lists and objects and odd member names come through", () => {
    const line = `{"s": "a\\"b\\\\c\\n\\u00e9 한글", "o": {}, "l": [], "": "empty", "1": "one", "0": "zero"}`;
    expect(JSON.parse(redactAuditLine(line))).toEqual(JSON.parse(line));
  });

  test("a text of megabytes goes out whole", () => {
    const line = JSON.stringify({ note: `a "b" \\ 한글\n`.repeat(300_000) });
    expect(line.length).toBeGreaterThan(4 * 1024 * 1024);
    // What the text comes to, not how fast this machine gets there.
    const shown = inOneLimit(() => redactAuditLine(line), 60_000);
    expect(shown === line).toBe(true);
  }, 90_000);

  test("a line there was no time to check is thrown, never written with a gap", async () => {
    const shown = whileChecksFail(() => redactAuditLine(`{"note": "fine"}`));
    await expect(shown).rejects.toMatchObject({ code: "TIME_LIMIT" });
  });

  test("a member redaction loses is withheld, never written as it was", () => {
    expect(redactAuditLine(`{"__proto__": "x", "after": 1}`)).toBe(
      `{"__proto__":"[REDACTED]","after":1}`,
    );
    expect(
      redactAuditLine(`{"__proto__": {"a": 1, "k": "${shaped}"}, "after": 2}`),
    ).toBe(`{"__proto__":{"a":1,"k":"[REDACTED]"},"after":2}`);
  });

  test("what is not one JSON value is refused", () => {
    for (const bad of [`{"a": 1} x`, `{"a": }`, `{"a" 1}`, `[1 2]`, ``]) {
      expect(() => redactAuditLine(bad)).toThrow();
    }
  });
});
