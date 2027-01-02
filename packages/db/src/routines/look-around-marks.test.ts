import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { LookAroundSource } from "@werft-ai/contracts";
import type {
  ChannelRoutineCreateInput,
  LookAroundMarkStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { catalogRepositories, lookAroundMarks, routines } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { createPostgresLookAroundMarks } from "./look-around-marks.ts";
import { createPostgresRoutineStore } from "./routine-store.ts";

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let marks: LookAroundMarkStore;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  marks = createPostgresLookAroundMarks(db);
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
}, 60_000);

afterEach(async () => {
  await client.close();
});

const MINUTE = 60_000;
const source = (
  kind: "code" | "issues" | "ci",
  repositoryId = "web",
): LookAroundSource => ({ id: crypto.randomUUID(), kind, repositoryId });
const lookAround = (
  sources: LookAroundSource[],
  over: Partial<ChannelRoutineCreateInput> = {},
) =>
  createPostgresRoutineStore(db).create(
    routineInput(world, { kind: "look_around", sources, ...over }),
  );
const dueKeys = async () =>
  (await marks.due(10)).map(({ repositoryId, kind }) => [repositoryId, kind]);
const keyOf = (kind: "code" | "issues" | "ci", repositoryId = "web") => ({
  workspaceId: world.workspaceId,
  repositoryId,
  kind,
});
const ago = (minutes: number) => sql`now() - ${minutes} * interval '1 minute'`;

describe("the marks due", () => {
  test("are one per repository and kind the routines name, however many agents and routines watch it", async () => {
    const other = await fixtureAgent(db, {
      id: crypto.randomUUID(),
      workspaceId: world.workspaceId,
      managingTeamId: await fixtureTeam(db, world.workspaceId),
      slug: "other",
      name: "other",
    });
    await lookAround([source("code"), source("ci")]);
    await lookAround([source("code"), { id: "past", kind: "past_tasks" }]);
    await lookAround([source("code")], { agentId: other });
    const due = await marks.due(10);
    expect(due.map(({ kind }) => kind).sort()).toEqual(["ci", "code"]);
    const code = due.find(({ kind }) => kind === "code");
    expect(code).toMatchObject({ ...keyOf("code"), branch: "main" });
    expect(code?.agentIds.sort()).toEqual([world.agentId, other].sort());
  });

  test("are of routines that are on and compare within two minutes, and of repositories still in the catalog", async () => {
    await lookAround([source("code")], { nextRunAt: Date.now() + 3 * MINUTE });
    expect(await dueKeys()).toEqual([]);
    const soon = await lookAround([source("ci"), source("code", "api")], {
      nextRunAt: Date.now() + MINUTE,
    });
    expect(await dueKeys()).toEqual([
      ["api", "code"],
      ["web", "ci"],
    ]);
    await db
      .update(catalogRepositories)
      .set({ removedAt: new Date() })
      .where(eq(catalogRepositories.id, "api"));
    expect(await dueKeys()).toEqual([["web", "ci"]]);
    await db
      .update(routines)
      .set({ state: "paused", pausedReason: "person", nextRunAt: null })
      .where(eq(routines.id, soon.id));
    expect(await dueKeys()).toEqual([]);
  });

  test("are taken by one replica, and again only five minutes later", async () => {
    await lookAround([source("code")]);
    const key = keyOf("code");
    expect(await Promise.all([marks.claim(key), marks.claim(key)])).toEqual([
      true,
      false,
    ]);
    expect(await dueKeys()).toEqual([]);
    await db.update(lookAroundMarks).set({ askedAt: ago(4) });
    expect(await marks.claim(key)).toBe(false);
    expect(await dueKeys()).toEqual([]);
    await db.update(lookAroundMarks).set({ askedAt: ago(5) });
    expect(await dueKeys()).toEqual([["web", "code"]]);
    expect(await marks.claim(key)).toBe(true);
  });
});

describe("the marks read lately", () => {
  test("are the workspace's own, of the repositories asked about, and none that failed or grew old", async () => {
    for (const key of [keyOf("code"), keyOf("ci"), keyOf("code", "api")]) {
      await marks.claim(key);
    }
    const fresh = (workspaceId = world.workspaceId) =>
      marks.fresh(workspaceId, ["web"]);
    // Taken and not read yet.
    expect(await fresh()).toEqual([]);
    await marks.record(keyOf("code"), "sha-1");
    await marks.record(keyOf("code", "api"), "sha-2");
    await marks.record(keyOf("ci"), null);
    const read = [
      { repositoryId: "web", kind: "code" as const, mark: "sha-1" },
    ];
    expect(await fresh()).toEqual(read);
    expect(await fresh(crypto.randomUUID())).toEqual([]);
    await db.update(lookAroundMarks).set({ readAt: ago(9) });
    expect(await fresh()).toEqual(read);
    await db.update(lookAroundMarks).set({ readAt: ago(10) });
    expect(await fresh()).toEqual([]);
    // One that fails now takes the earlier one away.
    await marks.record(keyOf("code"), "sha-3");
    await marks.record(keyOf("code"), null);
    expect(await fresh()).toEqual([]);
  });
});
