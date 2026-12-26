import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { createPostgresCommitAttributionLedger } from "./commit-attributions.ts";
import { createPostgresSessionAttributionStore } from "./session-attribution.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await client.query("SET session_replication_role = replica");
});

afterEach(async () => {
  await client.close();
});

const uuid = () => crypto.randomUUID();

async function person(): Promise<string> {
  const id = uuid();
  await client.query(
    "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'p')",
    [id, `${id}@example.invalid`],
  );
  return id;
}

async function workspace(): Promise<string> {
  const id = uuid();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [id, `ws-${id.slice(0, 8)}`],
  );
  return id;
}

async function session(workspaceId: string): Promise<string> {
  const id = uuid();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id, channel)
     VALUES ($1, $2::text, 'https://github.com/acme/app.git', 'main', $2::uuid, 'web')`,
    [id, workspaceId],
  );
  return id;
}

describe("a person's GitHub link in the session's workspace", () => {
  async function link(workspaceId: string, userId: string, githubId: string) {
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, external_user_name, verified_via, verified_at)
       VALUES ($1, $2, $3, 'github', 'github.com', $4, 'octocat', 'github_oauth', now())`,
      [uuid(), workspaceId, userId, githubId],
    );
  }

  test("is the active link as GitHub named it, none once revoked or in another workspace", async () => {
    const ws = await workspace();
    const other = await workspace();
    const alice = await person();
    const bob = await person();
    const sessionId = await session(ws);
    const store = createPostgresSessionAttributionStore(db);
    expect(await store.githubLinkOf(sessionId, alice)).toBeNull();

    await link(ws, alice, "583231");
    await link(other, bob, "778");
    expect(await store.githubLinkOf(sessionId.toUpperCase(), alice)).toEqual({
      id: "583231",
      login: "octocat",
    });
    expect(await store.githubLinkOf(sessionId, bob)).toBeNull();

    await client.query(
      "UPDATE linked_accounts SET status = 'revoked', revoked_reason = 'unlinked', revoked_at = now() WHERE user_id = $1",
      [alice],
    );
    expect(await store.githubLinkOf(sessionId, alice)).toBeNull();
    expect(await store.githubLinkOf(uuid(), alice)).toBeNull();
  });
});

describe("the issued bundles a turn's co-author adds", () => {
  const BOT = {
    name: "werft-dev[bot]",
    email: "41898282+werft-dev[bot]@users.noreply.github.com",
  };
  const OCTOCAT = {
    name: "octocat",
    email: "583231+octocat@users.noreply.github.com",
  };

  test("copies each issued author and Agent-Session with the new co-author, once", async () => {
    const ws = await workspace();
    const sessionId = await session(ws);
    const ledger = createPostgresCommitAttributionLedger(db);
    await ledger.record(sessionId, {
      author: BOT,
      coAuthor: null,
      agentSession: "https://c/s/1",
    });
    await ledger.recordTurnCoAuthor(sessionId.toUpperCase(), OCTOCAT);
    await ledger.recordTurnCoAuthor(sessionId, OCTOCAT);
    await ledger.recordTurnCoAuthor(sessionId, null);

    expect(await ledger.list(sessionId)).toEqual([
      { author: BOT, coAuthor: null, agentSession: "https://c/s/1" },
      { author: BOT, coAuthor: OCTOCAT, agentSession: "https://c/s/1" },
    ]);
  });

  test("with no bundle issued there is nothing to copy", async () => {
    const ws = await workspace();
    const sessionId = await session(ws);
    const ledger = createPostgresCommitAttributionLedger(db);
    await ledger.recordTurnCoAuthor(sessionId, OCTOCAT);
    expect(await ledger.list(sessionId)).toEqual([]);
  });
});
