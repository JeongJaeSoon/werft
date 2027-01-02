import { describe, expect, test } from "bun:test";
import { lockWatch, readLockOrder, watchOpened } from "./lock-order.ts";
import { migratedPGlite } from "./pglite.ts";
import { rowLocksOf } from "./row-locks.ts";

describe("rowLocksOf", () => {
  test.each([
    ["an update", "UPDATE sessions SET a = 1", ["sessions"]],
    [
      "drizzle's quoted update",
      'update "sessions" set "a" = $1 where "sessions"."id" = $2 returning "id"',
      ["sessions"],
    ],
    ["a delete", "DELETE FROM public.turns WHERE id = $1", ["turns"]],
    ["a plain read", "SELECT * FROM sessions s JOIN turns t ON true", []],
    ["a plain insert", "INSERT INTO turns (id) VALUES ($1)", []],
    [
      "an insert that writes over",
      "INSERT INTO turns (id) VALUES ($1) ON CONFLICT (id) DO UPDATE SET a = 1",
      ["turns"],
    ],
    [
      "every table of a read FOR UPDATE",
      "SELECT 1 FROM sessions s JOIN turns AS t ON t.session_id = s.id FOR UPDATE",
      ["sessions", "turns"],
    ],
    [
      "only the tables a lock names",
      "SELECT 1 FROM sessions s, turns t WHERE true FOR NO KEY UPDATE OF t",
      ["turns"],
    ],
    ["FOR SHARE", "SELECT 1 FROM users FOR SHARE", ["users"]],
    ["FOR KEY SHARE", "SELECT 1 FROM users FOR KEY SHARE", ["users"]],
    [
      "a lock that does not wait",
      "SELECT 1 FROM turns t FOR UPDATE OF t SKIP LOCKED",
      [],
    ],
    [
      "the inner query first",
      "UPDATE sessions SET a = 1 WHERE id IN (SELECT session_id FROM turns FOR UPDATE)",
      ["turns", "sessions"],
    ],
    [
      "a named query, by its tables and not its name",
      "WITH held AS (SELECT id FROM turns FOR UPDATE) SELECT 1 FROM held FOR UPDATE",
      ["turns"],
    ],
    [
      "words in a literal or a comment",
      "SELECT 'UPDATE turns' -- DELETE FROM users\n FROM sessions /* FOR UPDATE */",
      [],
    ],
    ["a substring", "SELECT substring(a FOR 3) FROM sessions", []],
  ])("%s", (_what, statement, tables) => {
    expect(rowLocksOf(statement)).toEqual(tables);
  });
});

const DOCUMENT = `# 잠금

## 차례

| 묶음 | 표 |
| --- | --- |
| 사람 | \`users\`, \`members\` |
| 세션 | \`sessions\` |
| 세션의 줄 | \`turns\`, \`attempts\` |
| 보낼 글 | \`outbox\` |

- \`elsewhere\`는 차례가 아닙니다.

## 거꾸로 잡는 짝

| 먼저 잡은 표 | 나중에 잡는 표 | 길 | 끊기면 |
| --- | --- | --- | --- |
| \`outbox\`, \`turns\` | \`users\` | \`a.ts\` | 다시 보냄 |

## 그 밖
`;

describe("the order", () => {
  test("is what the document's two tables say", () => {
    const { known, places, sessionRows } = readLockOrder(DOCUMENT);
    expect([...places.keys()]).toEqual([
      "users",
      "members",
      "sessions",
      "turns",
      "attempts",
      "outbox",
    ]);
    expect([...sessionRows]).toEqual(["turns", "attempts"]);
    expect([...known]).toEqual(["outbox>users", "turns>users"]);
  });

  test("names tables that exist, and lists no pair already in order", async () => {
    const { known, places } = readLockOrder();
    const client = await migratedPGlite();
    try {
      const { rows } = await client.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      );
      const tables = new Set(rows.map((row) => row.tablename));
      const pairs = [...known].map(
        (pair) => pair.split(">") as [string, string],
      );
      expect(places.size).toBeGreaterThan(30);
      expect(
        [...places.keys(), ...pairs.flat()].filter((t) => !tables.has(t)),
      ).toEqual([]);
      const place = (table: string) => places.get(table) ?? -1;
      expect(
        pairs.filter(([held, taken]) => place(held) < place(taken)),
      ).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe("a watched transaction", () => {
  const locked = { affectedRows: 1, rows: [] };
  const run = (...tables: string[]) => {
    const watch = lockWatch(readLockOrder(DOCUMENT));
    for (const table of tables) watch(`UPDATE ${table} SET a = 1`, locked);
  };

  test("may lock in the order, and the same table again", () => {
    run("users", "sessions", "outbox", "users");
    run("sessions", "elsewhere", "turns");
  });

  test("fails on a table that stands before one it holds", () => {
    expect(() => run("sessions", "members")).toThrow(
      "holds rows of sessions and now locks rows of members",
    );
  });

  test("may go the other way where the document lists the pair", () => {
    run("outbox", "users");
    expect(() => run("outbox", "members")).toThrow("holds rows of outbox");
  });

  test("may lock a session's rows in any order once it holds the session", () => {
    run("sessions", "attempts", "turns");
    expect(() => run("attempts", "turns")).toThrow("holds rows of attempts");
  });

  test("holds nothing of a statement that found no row", () => {
    const watch = lockWatch(readLockOrder(DOCUMENT));
    watch("SELECT 1 FROM outbox FOR UPDATE", { affectedRows: 0, rows: [] });
    watch("SELECT 1 FROM members FOR UPDATE", { affectedRows: 0, rows: [{}] });
    expect(() => watch("UPDATE users SET a = 1", locked)).toThrow(
      "holds rows of members",
    );
  });
});

describe("which transactions are watched", () => {
  const frame = (path: string) => `    at run (/w/${path}:12:3)`;
  const opened = (...paths: string[]) =>
    watchOpened(
      [
        "Error",
        frame("packages/testkit/src/pglite.ts"),
        frame("node_modules/drizzle-orm/pglite/session.js"),
        ...paths.map(frame),
      ].join("\n"),
    ) !== undefined;
  const product = "packages/db/src/sessions/message-intake.ts";

  test.each([
    ["one the product opens", true, [product, "packages/db/src/a.test.ts"]],
    ["one a test opens", false, ["packages/db/src/a.test.ts", product]],
    [
      "one that runs again",
      false,
      ["packages/db/src/control-shared.ts", product],
    ],
    [
      "one opened for a caller that is the product",
      true,
      ["packages/db/src/sessions/input-limits.ts", product],
    ],
    [
      "one opened for a caller that runs it again",
      false,
      [
        "packages/db/src/sessions/input-limits.ts",
        "packages/db/src/control-shared.ts",
      ],
    ],
  ])("%s: %p", (_what, watched, paths) => {
    expect(opened(...paths)).toBe(watched);
  });
});
