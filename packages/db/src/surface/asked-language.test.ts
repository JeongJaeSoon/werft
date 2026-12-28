import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { askedInLine } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { askedLanguageLine } from "./asked-language.ts";

const WORKSPACE = randomUUID();
const MINA = randomUUID();
const JUN = randomUUID();
const by = (userId: string, auth: object = {}) => ({
  requesterKind: "user",
  requesterId: userId,
  requesterAuth: { method: "unauthenticated", ...auth },
});
const FROM = { carried_from: { turn: "1", reason: "wait" } };
const root = (userId: string) => ({
  requester_kind: "user",
  requester_id: userId,
  requester_auth: null,
  via: [],
});

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
}, 60_000);
afterAll(async () => {
  await client.close();
});

type Row = { message: string; [column: string]: unknown };

/** What the last of the turns is told, the others before it in its session. */
async function told(...rows: Row[]): Promise<string | null> {
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner",
    workspaceId: WORKSPACE as never,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
  });
  const written = await db
    .insert(turns)
    .values(
      rows.map((row, index) => ({
        ...row,
        sessionId,
        sequence: index + 1,
        status: "queued" as const,
      })),
    )
    .returning();
  const last = written.find(({ sequence }) => sequence === rows.length);
  if (last === undefined) throw new Error("no turn");
  return askedLanguageLine(db, last);
}

const KOREAN = { message: "표에 GET /health도 넣어 줘" };
const WOKEN = {
  message: "The pull request you waited for has a new review.",
  requesterKind: "agent",
  requesterId: randomUUID(),
  requesterAuth: {
    method: "wait",
    wait_id: randomUUID(),
    root: root(MINA),
    ...FROM,
  },
};

test("a woken turn is told the language of the person it is for, and not another's", async () => {
  expect(await told({ ...KOREAN, ...by(MINA) }, WOKEN)).toBe(askedInLine("ko"));
  expect(
    await told(
      { ...KOREAN, ...by(MINA) },
      { message: "Thanks, this looks good to me", ...by(JUN) },
      WOKEN,
    ),
  ).toBe(askedInLine("ko"));
});

test("what they wrote last counts, past words that do not say and what others wrote for them", async () => {
  expect(
    await told(
      { ...KOREAN, ...by(MINA) },
      { message: "Please go on in English from here", ...by(MINA) },
      { message: "#412?", ...by(MINA) },
      { message: "그대로 이어서 합니다", ...by(MINA, FROM) },
      { message: "다 했습니다", ...by(MINA, { via: [{ agent: "b" }] }) },
      WOKEN,
    ),
  ).toBe(askedInLine("en"));
});

test("a message deleted in Slack does not count", async () => {
  const at = { team_id: "T0ACME", channel_id: "C0ROOM1", ts: "1700000000.1" };
  const wrote = {
    message: "Please go on in English from here",
    ...by(MINA),
    sources: { direct: [at], inherited: [] },
  };
  expect(await told({ ...KOREAN, ...by(MINA) }, wrote, WOKEN)).toBe(
    askedInLine("en"),
  );
  await client.query(
    `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
     VALUES ($1, $2, $3, $4, now())`,
    [WORKSPACE, at.team_id, at.channel_id, at.ts],
  );
  expect(await told({ ...KOREAN, ...by(MINA) }, wrote, WOKEN)).toBe(
    askedInLine("ko"),
  );
});

test("a turn that carries on after a stop is told it too, for whoever asked", async () => {
  expect(
    await told(
      { ...KOREAN, ...by(MINA) },
      { message: "Go on where you stopped.", ...by(MINA, FROM) },
    ),
  ).toBe(askedInLine("ko"));
});

test("a turn that goes on after an approval is told it, past an answer of a tool in English", async () => {
  expect(
    await told(
      { ...KOREAN, ...by(MINA) },
      { message: "Retry with the repository id.", ...by(MINA, FROM) },
      { message: "The call was approved.", ...by(MINA, FROM) },
    ),
  ).toBe(askedInLine("ko"));
});

test("a person's own message is told its own language, in any but English", async () => {
  expect(await told({ ...KOREAN, ...by(MINA) })).toBe(askedInLine("ko"));
  expect(
    await told(
      { ...KOREAN, ...by(MINA) },
      { message: "表に GET /health も入れてください", ...by(MINA) },
    ),
  ).toBe(askedInLine("ja"));
  const english = { message: "Please go on in English from here" };
  expect(
    await told({ ...KOREAN, ...by(MINA) }, { ...english, ...by(MINA) }),
  ).toBeNull();
});

test("nothing is told of words another agent or a key wrote, nor where the asker's do not say", async () => {
  expect(
    await told({ ...KOREAN, ...by(MINA, { via: [{ agent: "b" }] }) }),
  ).toBeNull();
  expect(
    await told({ ...KOREAN, ...by(MINA), requesterKind: "api_key" }),
  ).toBeNull();
  expect(
    await told({ ...KOREAN, ...by(MINA) }, { message: "yes", ...by(MINA) }),
  ).toBeNull();
  expect(await told({ message: "#412?", ...by(MINA) }, WOKEN)).toBeNull();
  expect(await told({ ...KOREAN, ...by(JUN) }, WOKEN)).toBeNull();
});
