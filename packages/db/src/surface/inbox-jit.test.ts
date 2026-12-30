import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { parseUserId, parseWorkspaceId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresEndingNoticeStore,
  createPostgresStoppedWaitStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresAccountNoticeStore } from "./account-notices.ts";

// What a person's inbox and Home tab list: its large statements never wait on
// JIT, however much of it one person has gathered.

let client: PGlite;
let db: Database;
/** Each statement sent through `db`, and the `jit` it ran under. */
const sent: { text: string; jit: string | undefined }[] = [];

const jitOf = async (on: Pick<PGlite, "query">) =>
  (await on.query<{ jit: string }>("SHOW jit")).rows[0]?.jit;

beforeAll(async () => {
  client = await migratedPGlite();
  const watch =
    <On extends Pick<PGlite, "query">>(on: On): On["query"] =>
    async (text, params, options) => {
      sent.push({ text, jit: await jitOf(on) });
      return on.query(text, params, options);
    };
  const watched = new Proxy(client, {
    get(target, key) {
      if (key === "query") return watch(target);
      if (key === "transaction") {
        return (run: Parameters<PGlite["transaction"]>[0]) =>
          target.transaction((tx) => run({ ...tx, query: watch(tx) }));
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  db = drizzle(watched, { schema }) as unknown as Database;
  await client.exec("SET jit = on");
}, 60_000);

afterAll(() => client.close());

const workspaceId = parseWorkspaceId(crypto.randomUUID());
const userId = parseUserId(crypto.randomUUID());
const viewer = { userId, apiKeyId: null, agentIds: [] };

test.each<[string, () => Promise<unknown>]>([
  [
    "account notices",
    () =>
      createPostgresAccountNoticeStore(db).list({
        workspaceId,
        userId,
        viewer,
        limit: 10,
      }),
  ],
  [
    "stopped waits",
    () =>
      createPostgresStoppedWaitStore(db).list({
        workspaceId,
        askedBy: userId,
        viewer,
        limit: 10,
      }),
  ],
  [
    "ending notices",
    () =>
      createPostgresEndingNoticeStore(db).list({
        workspaceId,
        userId,
        viewer,
        limit: 10,
      }),
  ],
])(
  "%s runs its large statement with JIT off, and leaves the connection's setting",
  async (_, list) => {
    sent.length = 0;
    await list();
    const [largest] = [...sent].sort((a, b) => b.text.length - a.text.length);
    expect(largest?.jit).toBe("off");
    expect(await jitOf(client)).toBe("on");
  },
);
