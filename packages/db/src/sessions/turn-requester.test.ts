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

  test("the caller on GitHub is who wrote the comment, whoever the session goes on for", async () => {
    const ws = await workspace();
    const alice = await person();
    await link(ws, alice, "583231");
    const store = createPostgresSessionAttributionStore(db);
    const calledBy = async (githubId: number, login: string) => {
      const mentionId = uuid();
      await client.query(
        `INSERT INTO github_mentions (id, workspace_id, github_repository_id, repository_id, number, source, comment_id, author_id, author_login)
         VALUES ($1, $2, 1, 'app', 7, 'comment', $3, $3, $4)`,
        [mentionId, ws, githubId, login],
      );
      return { method: "github_mention", mention_id: mentionId };
    };
    const turn = (sessionId: string, sequence: number, auth: object | null) =>
      client.query(
        "INSERT INTO turns (session_id, sequence, message, status, actor_id, requester_auth) VALUES ($1, $2, 'hi', 'queued', $3, $4)",
        [sessionId, sequence, alice, auth && JSON.stringify(auth)],
      );

    // Linked in another workspace alone, and linked here once.
    const [bob, carol] = [await person(), await person()];
    await link(await workspace(), bob, "77");
    await link(ws, carol, "78");
    await client.query(
      "UPDATE linked_accounts SET status = 'revoked', revoked_reason = 'unlinked', revoked_at = now() WHERE user_id = $1",
      [carol],
    );

    const called = await session(ws);
    await client.query("UPDATE sessions SET channel = NULL WHERE id = $1", [
      called,
    ]);
    await turn(called, 1, await calledBy(583231, "octocat-new"));
    await turn(called, 2, await calledBy(42, "hubot"));
    await turn(called, 3, null);
    await turn(called, 4, await calledBy(77, "bob"));
    await turn(called, 5, await calledBy(78, "carol"));
    const callerOf = async (sequence: number) =>
      (await store.requesterOfTurn(called, sequence))?.caller;
    expect(await callerOf(1)).toEqual({
      id: "583231",
      login: "octocat-new",
      linked: true,
    });
    expect(await callerOf(2)).toEqual({
      id: "42",
      login: "hubot",
      linked: false,
    });
    expect(await callerOf(3)).toBeNull();
    for (const sequence of [4, 5]) {
      expect(await callerOf(sequence)).toMatchObject({ linked: false });
    }
    expect((await store.attribution(called))?.trigger).toBe("github");

    const onTheWeb = await session(ws);
    await turn(onTheWeb, 1, null);
    await turn(onTheWeb, 2, await calledBy(43, "mona"));
    expect((await store.attribution(onTheWeb))?.trigger).toBe("web");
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
