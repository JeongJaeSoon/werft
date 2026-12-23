import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WerftConfig } from "@werft-ai/contracts";
import type { WerftConfigKey, WerftConfigMemory } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  catalogRepositories,
  repositoryConfigs,
  workspaces,
} from "../schema.ts";
import { createPostgresSettingsDocumentStore } from "../sessions/settings-document.ts";
import { acting, person } from "../testing/people.ts";
import {
  agentRepositoryConfigs,
  createPostgresWerftConfigMemory,
} from "./repository-configs.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let memory: WerftConfigMemory;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  memory = createPostgresWerftConfigMemory(db);
  await db.insert(catalogRepositories).values(
    ["web", "api"].map((id) => ({
      id,
      owner: "acme",
      name: id,
      branch: "main",
      url: `https://github.com/acme/${id}.git`,
      source: "seed",
    })),
  );
});

afterEach(async () => {
  await client.close();
});

const at = (second: number) => new Date(Date.UTC(2026, 11, 21, 0, 0, second));
const config = (docker: boolean): WerftConfig => ({
  version: 1,
  tools: {},
  docker,
  env: {},
  setup: [],
  start: [],
});
const unseen = { reason: null, line: null, headCommit: null } as const;

async function workspace(): Promise<WerftConfigKey> {
  const id = crypto.randomUUID();
  await db.insert(workspaces).values({ id, slug: id, name: "w" });
  return { workspaceId: id, repositoryId: "web", branch: "main" };
}

describe("the memory of a repository branch's config", () => {
  test("agent detail returns only linked repositories on this workspace and catalog branch, without commands or values", async () => {
    const target = await workspace();
    const other = await workspace();
    const id = crypto.randomUUID();
    const pin = {
      repositories: ["web"],
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: false,
      },
      actions_allow: [],
    };
    const read = () => agentRepositoryConfigs(db, target.workspaceId, id, pin);
    for (const key of [
      other,
      { ...target, branch: "next" },
      { ...target, repositoryId: "api" },
    ]) {
      await memory.record(key, {
        startedAt: at(1),
        outcome: "absent",
        ...unseen,
        good: { kind: "clear" },
      });
    }
    expect(await read()).toEqual([{ repository: "acme/web", read: null }]);
    const commit = crypto.randomUUID().replaceAll("-", "");
    await memory.record(target, {
      startedAt: at(2),
      outcome: "ok",
      reason: "extra_field",
      line: null,
      headCommit: commit,
      good: {
        kind: "set",
        commit,
        at: at(2),
        config: {
          ...config(true),
          env: { COLOR: "red", XDG_CONFIG_HOME: ".cfg" },
          setup: [{ run: "make", when: ["session_start"] }],
          start: [{ run: "serve", when: "on_request" }],
        },
      },
    });
    expect(await read()).toEqual([
      {
        repository: "acme/web",
        read: {
          outcome: "ok",
          checked_at: at(2).toISOString(),
          commit: commit.slice(0, 7),
          line: null,
          wrong_name: false,
          docker: true,
          unusable_names: ["XDG_CONFIG_HOME"],
        },
      },
    ]);
    await memory.record(target, {
      startedAt: at(3),
      outcome: "invalid",
      reason: "field_shape",
      line: 12,
      headCommit: "new",
      good: { kind: "keep" },
    });
    expect((await read())[0]?.read).toMatchObject({
      outcome: "invalid",
      line: 12,
      docker: true,
    });
    expect(
      await agentRepositoryConfigs(db, target.workspaceId, id, undefined),
    ).toEqual([]);
  });

  test("no row is not read yet", async () => {
    expect(await memory.read(await workspace())).toBeNull();
  });

  test("a config that passed is stored whole, and read as it was", async () => {
    const key = await workspace();
    await memory.record(key, {
      startedAt: at(1),
      outcome: "ok",
      ...unseen,
      reason: "future_field",
      headCommit: "c1",
      good: { kind: "set", commit: "c1", config: config(true), at: at(1) },
    });
    expect(await memory.read(key)).toEqual({
      checkedAt: at(1),
      outcome: "ok",
      reason: "future_field",
      line: null,
      headCommit: "c1",
      good: { commit: "c1", config: config(true), at: at(1) },
    });
  });

  test("a read that failed keeps the config and the commit, and says what happened", async () => {
    const key = await workspace();
    await memory.record(key, {
      startedAt: at(1),
      outcome: "ok",
      ...unseen,
      headCommit: "c1",
      good: { kind: "set", commit: "c1", config: config(true), at: at(1) },
    });
    await memory.record(key, {
      startedAt: at(2),
      outcome: "invalid",
      reason: "field_shape",
      line: 3,
      headCommit: null,
      good: { kind: "keep" },
    });
    expect(await memory.read(key)).toEqual({
      checkedAt: at(2),
      outcome: "invalid",
      reason: "field_shape",
      line: 3,
      headCommit: "c1",
      good: { commit: "c1", config: config(true), at: at(1) },
    });
  });

  test("a tree with no file clears the config", async () => {
    const key = await workspace();
    await memory.record(key, {
      startedAt: at(1),
      outcome: "ok",
      ...unseen,
      headCommit: "c1",
      good: { kind: "set", commit: "c1", config: config(true), at: at(1) },
    });
    await memory.record(key, {
      startedAt: at(2),
      outcome: "absent",
      ...unseen,
      headCommit: "c2",
      good: { kind: "clear" },
    });
    expect(await memory.read(key)).toMatchObject({
      outcome: "absent",
      headCommit: "c2",
      good: null,
    });
  });

  test("a read that started earlier does not overwrite one that started later, whichever ends first", async () => {
    const key = await workspace();
    const newer = {
      startedAt: at(20),
      outcome: "ok" as const,
      ...unseen,
      headCommit: "new",
      good: {
        kind: "set" as const,
        commit: "new",
        config: config(false),
        at: at(20),
      },
    };
    const older = {
      startedAt: at(10),
      outcome: "ok" as const,
      ...unseen,
      headCommit: "old",
      good: {
        kind: "set" as const,
        commit: "old",
        config: config(true),
        at: at(10),
      },
    };
    await memory.record(key, newer);
    await memory.record(key, older);
    expect(await memory.read(key)).toMatchObject({
      checkedAt: at(20),
      headCommit: "new",
      good: { commit: "new", config: config(false) },
    });
    // The old one is also kept out when it is the first to arrive.
    const other = await workspace();
    await memory.record(other, older);
    await memory.record(other, newer);
    expect((await memory.read(other))?.headCommit).toBe("new");
    // A read that began at the same instant is not newer.
    await memory.record(other, { ...older, startedAt: at(20) });
    expect((await memory.read(other))?.headCommit).toBe("new");
  });

  test("two workspaces and two repositories keep their own rows", async () => {
    const first = await workspace();
    const second = await workspace();
    const sibling = { ...first, repositoryId: "api" };
    const branch = { ...first, branch: "next" };
    for (const [key, docker] of [
      [first, true],
      [second, false],
      [sibling, false],
      [branch, true],
    ] as const) {
      await memory.record(key, {
        startedAt: at(1),
        outcome: "ok",
        ...unseen,
        headCommit: `${key.workspaceId}${key.repositoryId}${key.branch}`,
        good: {
          kind: "set",
          commit: "c",
          config: config(docker),
          at: at(1),
        },
      });
    }
    await memory.record(sibling, {
      startedAt: at(2),
      outcome: "absent",
      ...unseen,
      good: { kind: "clear" },
    });
    expect((await memory.read(first))?.good?.config).toEqual(config(true));
    expect((await memory.read(second))?.good?.config).toEqual(config(false));
    expect((await memory.read(branch))?.good?.config).toEqual(config(true));
    expect((await memory.read(sibling))?.good).toBeNull();
  });

  test("a commit or a time without its config, or the reverse, is refused by the table", async () => {
    const key = await workspace();
    const row = { ...key, checkedAt: at(1), outcome: "ok" };
    const insert = async (
      more: Partial<typeof repositoryConfigs.$inferInsert>,
    ) => {
      await db.insert(repositoryConfigs).values({ ...row, ...more });
    };
    await expect(insert({ goodCommit: "c" })).rejects.toThrow();
    await expect(
      insert({ goodConfig: config(true), goodAt: at(1) }),
    ).rejects.toThrow();
    await expect(insert({ outcome: "fine" })).rejects.toThrow();
  });

  test("a workspace's rows go with it", async () => {
    const key = await workspace();
    await memory.record(key, {
      startedAt: at(1),
      outcome: "absent",
      ...unseen,
      good: { kind: "clear" },
    });
    await db.delete(workspaces).where(eq(workspaces.id, key.workspaceId));
    const [left] = (
      await db.execute(sql`SELECT count(*)::int AS n FROM repository_configs`)
    ).rows as { n: number }[];
    expect(left?.n).toBe(0);
  });

  test("disabling a repository in the settings console clears only its configs and keeps its catalog row", async () => {
    const key = await workspace();
    const admin = acting(await person(db, key.workspaceId, "admin"));
    await db
      .update(catalogRepositories)
      .set({ source: "console", authKind: "none" })
      .where(eq(catalogRepositories.id, key.repositoryId));
    const sibling = { ...key, repositoryId: "api" };
    for (const target of [key, { ...key, branch: "next" }, sibling]) {
      await memory.record(target, {
        startedAt: at(1),
        outcome: "ok",
        ...unseen,
        headCommit: "c1",
        good: { kind: "set", commit: "c1", config: config(true), at: at(1) },
      });
    }
    const count = () =>
      db.$count(
        repositoryConfigs,
        eq(repositoryConfigs.repositoryId, key.repositoryId),
      );
    expect(await count()).toBe(2);
    const result = await createPostgresSettingsDocumentStore(db).disable(
      { kind: "repository", id: key.repositoryId },
      admin,
    );
    expect(result.outcome).toBe("done");
    const [row] = await db
      .select({ removedAt: catalogRepositories.removedAt })
      .from(catalogRepositories)
      .where(eq(catalogRepositories.id, key.repositoryId));
    expect(row?.removedAt).toBeInstanceOf(Date);
    expect(await count()).toBe(0);
    expect((await memory.read(sibling))?.good?.commit).toBe("c1");
  });

  test("removing a repository clears its rows and blocks late writes", async () => {
    const key = await workspace();
    const write = () =>
      memory.record(key, {
        startedAt: at(1),
        outcome: "ok",
        ...unseen,
        headCommit: "c1",
        good: { kind: "set", commit: "c1", config: config(true), at: at(1) },
      });
    await write();
    expect((await memory.read(key))?.good?.commit).toBe("c1");
    await db
      .delete(catalogRepositories)
      .where(eq(catalogRepositories.id, key.repositoryId));
    await write();
    expect(await memory.read(key)).toBeNull();
    await db.update(catalogRepositories).set({ removedAt: at(2) });
    await memory.record(
      { ...key, repositoryId: "api" },
      {
        startedAt: at(1),
        outcome: "unreachable",
        ...unseen,
        good: { kind: "keep" },
      },
    );
    expect(await memory.read({ ...key, repositoryId: "api" })).toBeNull();
  });
});
