import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor, type SecretAudit, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { createPostgresGitHubAppStore } from "./github-apps.ts";

test("a webhook secret is stored over the one that was read only, and an App says whether another workspace has it", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const apps = createPostgresGitHubAppStore(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const workspace = async () => {
    const id = randomUUID();
    const userId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "x",
      displayName: "owner person",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: id, userId, role: "owner" });
    const audit = (): SecretAudit => ({
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: id,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        randomUUID(),
      ),
      receiptId: randomUUID(),
    });
    return { id, audit };
  };
  const connect = async (
    { id, audit }: Awaited<ReturnType<typeof workspace>>,
    apiBase = "https://api.github.com",
  ) => {
    const put = await apps.put(
      id,
      { kind: "role", role: "author" },
      {
        appId: 101,
        slug: "app-101",
        name: "App 101",
        htmlUrl: "https://github.com/apps/app-101",
        clientId: null,
        permissions: {},
        apiBase,
      },
      randomUUID(),
      audit(),
    );
    if (put.outcome !== "stored") throw new Error(put.outcome);
    return put.app.id;
  };
  const first = await workspace();
  const app = await connect(first);
  const read = async () => {
    const record = await apps.get(first.id, app);
    if (!record) throw new Error("the App is gone");
    return record;
  };
  const values = async () =>
    (await apps.webhookSecrets(101)).map(({ secret }) => secret);
  const store = async (value: string, over?: Date | null) =>
    (await apps.setWebhookSecret(first.id, app, value, first.audit(), over))
      .outcome;

  const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()];
  expect((await read()).webhookSecretAt).toBe(null);
  expect(await store(one, null)).toBe("stored");
  expect(await store(two, null)).toBe("moved");
  expect(await values()).toEqual([one]);
  const { webhookSecretAt } = await read();
  await Bun.sleep(5);
  expect(await store(two, webhookSecretAt)).toBe("stored");
  expect(await store(three, webhookSecretAt)).toBe("moved");
  expect(await values()).toEqual([two]);
  // Entered by hand, it replaces whatever is there.
  expect(await store(three)).toBe("stored");
  expect(await values()).toEqual([three]);

  expect((await read()).shared).toBe(false);
  await connect(await workspace(), "https://github.example.test/api/v3");
  expect((await read()).shared).toBe(false);
  const second = await workspace();
  const theirs = await connect(second);
  expect((await read()).shared).toBe(true);
  await apps.delete(
    second.id,
    { kind: "connection", id: theirs },
    second.audit(),
  );
  expect((await read()).shared).toBe(false);
});
