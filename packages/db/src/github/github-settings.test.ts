import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import {
  GITHUB_CEILING_DEFAULT,
  type GitHubCeiling,
  scopesForRole,
} from "@werft-ai/contracts";
import { callerFor, type SecretAudit, SecretKey } from "@werft-ai/platform";
import { fakeGitHubClientSecret } from "@werft-ai/platform/testing/github";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  githubWorkspaceSettings,
  memberships,
  users,
  workspaces,
} from "../schema.ts";
import { secretTransaction } from "../secrets/secret-values.ts";
import {
  createPostgresGitHubAppStore,
  writeOAuthSecret,
} from "./github-apps.ts";
import {
  createPostgresGitHubSettingsStore,
  ensureRepositoryCeilingWhenUnset,
} from "./github-settings.ts";

const storedCeilings = async (db: Database): Promise<unknown[]> =>
  (
    await db
      .select({ ceiling: githubWorkspaceSettings.ceiling })
      .from(githubWorkspaceSettings)
  ).map((row) => row.ceiling);

test("a workspace's first settings row allows the default GitHub features", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: "fresh", name: "Fresh" });
  await ensureRepositoryCeilingWhenUnset(db, id);
  expect(await storedCeilings(db)).toEqual([
    { ...GITHUB_CEILING_DEFAULT, issues: false },
  ]);
});

// A release before the key's removal refuses a stored ceiling without it, so
// every write keeps it: read from the row, for a store's own read drops it.
describe("a stored ceiling keeps the retired issues key, off", () => {
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  async function setup() {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    const userId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "stored", name: "Stored" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "x",
      displayName: "Owner",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    const audit = (): SecretAudit => ({
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        randomUUID(),
      ),
      receiptId: randomUUID(),
    });
    return { client, db, workspaceId, userId, audit };
  }

  test("when the ceiling is saved, the first time and again", async () => {
    const { client, db, workspaceId, userId } = await setup();
    await using _ = client;
    const store = createPostgresGitHubSettingsStore(db);
    const save = (ceiling: GitHubCeiling, revision: number) =>
      store.putCeiling({
        workspaceId,
        ceiling,
        revision,
        updatedBy: userId,
        actor: {
          principal: { kind: "user", id: userId },
          actor_user_id: userId,
          agent_id: null,
        },
        requestId: randomUUID(),
      });
    const first = { ...GITHUB_CEILING_DEFAULT, workflows: false };
    expect((await save(first, 0)).outcome).toBe("stored");
    expect(await storedCeilings(db)).toEqual([{ ...first, issues: false }]);
    const second = { ...first, workflows: true };
    expect((await save(second, 1)).outcome).toBe("stored");
    expect(await storedCeilings(db)).toEqual([{ ...second, issues: false }]);
  });

  test("when a first author App makes the row", async () => {
    const { client, db, workspaceId, audit } = await setup();
    await using _ = client;
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs1", format: "pem" })
      .toString()
      .trim();
    const made = await createPostgresGitHubAppStore(db, key).put(
      workspaceId,
      { kind: "role", role: "author" },
      {
        appId: 11,
        slug: "app-11",
        name: "App 11",
        htmlUrl: "https://github.com/apps/app-11",
        clientId: "Iv23li11",
        permissions: { contents: "write", metadata: "read" },
        apiBase: "https://api.github.com",
      },
      pem,
      audit(),
    );
    expect(made.outcome).toBe("stored");
    expect(await storedCeilings(db)).toEqual([
      { ...GITHUB_CEILING_DEFAULT, issues: false },
    ]);
  });

  test("when an App's client secret makes the row", async () => {
    const { client, db, workspaceId, audit } = await setup();
    await using _ = client;
    await secretTransaction(db, key, (tx, keys) =>
      writeOAuthSecret(
        tx,
        keys,
        { id: randomUUID(), workspaceId },
        fakeGitHubClientSecret(),
        audit(),
      ),
    );
    expect(await storedCeilings(db)).toEqual([
      { ...GITHUB_CEILING_DEFAULT, issues: false },
    ]);
  });
});
