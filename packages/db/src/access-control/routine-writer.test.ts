import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SlackUserKind } from "@werft-ai/contracts";
import {
  guestUse,
  type Principal,
  type RoutineStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { requesterSlackKindOf } from "../sessions/attempt-requesters.ts";
import { slackPeopleKinds } from "../surface/schema-slack-people.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import {
  routineRequesterAuth,
  unkeptRoutineTurnKind,
} from "./routine-writer.ts";

const MAKER = randomUUID();
const SAVER = randomUUID();

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let teamId: string;
let store: RoutineStore;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  const [install] = await db
    .select({ teamId: schema.slackInstallations.teamId })
    .from(schema.slackInstallations)
    .where(eq(schema.slackInstallations.id, world.installationId));
  if (!install?.teamId) throw new Error("no install");
  teamId = install.teamId;
  // Connected, so an account it has said nothing of is to be asked about.
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    provider: "slack_bot",
    installationId: world.installationId,
    externalPrincipalId: "UBOT",
    credentialRef: `slack_app:${world.installationId}/slack_bot_token`,
    status: "active",
  });
  store = createPostgresRoutineStore(db);
  await person(MAKER);
  await person(SAVER);
  // So the stored setting is what is read.
  guestUse.open = true;
}, 60_000);

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

/** A member row with a linked Slack account named after them. */
async function person(id: string) {
  await db
    .insert(schema.users)
    .values({ id, email: `${id}@example.invalid`, displayName: "p" });
  await db
    .insert(schema.memberships)
    .values({ workspaceId: world.workspaceId, userId: id, role: "member" });
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId: id,
    provider: "slack",
    externalTenant: teamId,
    externalUserId: `U${id.slice(0, 8).toUpperCase()}`,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
}

const told = async (id: string, kind: SlackUserKind) => {
  const seenAt = new Date();
  await db
    .insert(slackPeopleKinds)
    .values({
      installationId: world.installationId,
      slackUserId: `U${id.slice(0, 8).toUpperCase()}`,
      kind,
      seenAt,
    })
    .onConflictDoUpdate({
      target: [slackPeopleKinds.installationId, slackPeopleKinds.slackUserId],
      set: { kind, seenAt },
    });
};

const leaves = async (id: string) => {
  await db
    .delete(schema.memberships)
    .where(
      and(
        eq(schema.memberships.workspaceId, world.workspaceId),
        eq(schema.memberships.userId, id),
      ),
    );
  await db
    .update(schema.linkedAccounts)
    .set({
      status: "revoked",
      revokedReason: "unlinked",
      revokedAt: new Date(),
    })
    .where(eq(schema.linkedAccounts.userId, id));
};

/** The setting as an owner's switch stores it; undefined takes it away. */
const guests = (enabled: boolean | undefined) =>
  db.update(schema.workspaces).set({
    settings:
      enabled === undefined
        ? sql`settings - 'slack_guest_enabled'`
        : sql`jsonb_set(settings, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean))`,
  });

/** `userId` on the console, or as Slack's event told of them. */
const by = (userId: string, slack?: SlackUserKind | "untold"): Principal => ({
  ownerId: world.workspaceId,
  actor: {
    principal:
      slack === undefined
        ? { kind: "user", id: userId }
        : { kind: "installation", id: world.installationId },
    userId,
    workspaceId: world.workspaceId,
    apiKeyId: null,
    ...(slack === undefined || slack === "untold"
      ? {}
      : { slackUserKind: slack }),
  },
});

const made = async (principal: Principal) => {
  const input = routineInput(world, {
    createdByUserId: principal.actor?.userId ?? null,
  });
  const result = await store.createAudited(input, null, {
    principal,
    receiptId: randomUUID(),
    idempotencyKey: randomUUID(),
    payloadHash: "hash",
  });
  if (result.outcome !== "created") throw new Error(result.outcome);
  return result.routine.id;
};

const saved = (
  routineId: string,
  principal: Principal,
  instructions = "list last week's pull requests",
) =>
  store.saveAudited(
    world.workspaceId,
    routineId,
    { instructions, hiddenFromWriter: false },
    {
      principal,
      receiptId: randomUUID(),
      operation: "save_routine_instructions",
      teamChangedAt: null,
    },
  );

/** A routine from before who wrote it was kept. */
const older = async (createdByUserId: string | null) => {
  const routine = await store.create(routineInput(world, { createdByUserId }));
  return routine.id;
};

const kept = async (routineId: string) => {
  const [row] = await db
    .select({
      by: schema.routines.instructionsByUserId,
      kind: schema.routines.instructionsByKind,
    })
    .from(schema.routines)
    .where(eq(schema.routines.id, routineId));
  return row;
};

describe("what a routine keeps of who wrote its instructions", () => {
  test("on the console, as their linked accounts were told", async () => {
    for (const [linked, kind] of [
      [undefined, "unknown"],
      ["member", "member"],
      ["guest", "guest"],
      ["external", "external"],
    ] as const) {
      if (linked !== undefined) await told(MAKER, linked);
      const id = await made(by(MAKER));
      expect(await kept(id)).toEqual({ by: MAKER, kind });
    }
    // An account taken off still says what it last said of them.
    await leaves(MAKER);
    expect((await kept(await made(by(MAKER))))?.kind).toBe("external");
    // Nothing holds one it said is a member: their role here says it.
    await told(MAKER, "member");
    expect((await kept(await made(by(MAKER))))?.kind).toBe("unknown");
    await db.insert(schema.memberships).values({
      workspaceId: world.workspaceId,
      userId: MAKER,
      role: "member",
    });
    expect((await kept(await made(by(MAKER))))?.kind).toBe("member");
  });

  test("on Slack, as its event said", async () => {
    for (const [slack, kind] of [
      ["member", "member"],
      ["guest", "guest"],
      ["external", "external"],
      ["untold", "unknown"],
    ] as const) {
      const id = await made(by(MAKER, slack));
      expect(await kept(id)).toEqual({ by: MAKER, kind });
    }
  });

  test("whoever saves them is the one kept, changed or not, with a receipt that says which", async () => {
    await told(MAKER, "member");
    await told(SAVER, "guest");
    const id = await made(by(MAKER));
    await saved(id, by(SAVER), "something else");
    expect(await kept(id)).toEqual({ by: SAVER, kind: "guest" });
    expect(await store.holdOf(id)).toBe("guest_instructions");
    expect(await saved(id, by(MAKER), "something else")).toMatchObject({
      routine: { instructions: "something else" },
    });
    expect(await kept(id)).toEqual({ by: MAKER, kind: "member" });
    expect(await store.holdOf(id)).toBeNull();
    const receipts = await db
      .select({ result: schema.receipts.result })
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "save_routine_instructions"));
    expect(
      receipts.map((r) => (r.result as { changed: boolean }).changed).sort(),
    ).toEqual([false, true]);
  });

  test("where a search found what they were written from goes once a person changes them, not when saved as they were", async () => {
    const foundBySearch = {
      history: [],
      search: [{ id: "C0PRODUCT", name: "product" }],
      found_at: "2026-12-03T04:12:00.000Z",
    };
    const { id, instructions } = await store.create(
      routineInput(world, { foundBySearch }),
    );
    expect(await saved(id, by(SAVER), instructions)).toMatchObject({
      routine: { foundBySearch },
    });
    expect(await saved(id, by(SAVER), "something else")).toMatchObject({
      routine: { foundBySearch: null },
    });
  });

  test("with a key that names no one: a person's own key says nothing of them", async () => {
    const withKey = (apiKeyKind: "personal" | "operator"): Principal => ({
      ownerId: world.workspaceId,
      actor: {
        principal: { kind: "api_key", id: randomUUID() },
        userId: null,
        workspaceId: world.workspaceId,
        apiKeyId: null,
        apiKeyKind,
      },
    });
    for (const [key, kind] of [
      ["personal", "unknown"],
      ["operator", "member"],
    ] as const) {
      const id = await made(withKey(key));
      expect(await kept(id)).toEqual({ by: null, kind });
    }
  });

  test("one that is over is not saved", async () => {
    const id = await made(by(MAKER, "member"));
    await db
      .update(schema.routines)
      .set({ state: "ended", nextRunAt: null })
      .where(eq(schema.routines.id, id));
    expect(await saved(id, by(SAVER, "guest"))).toBeNull();
    expect(await kept(id)).toEqual({ by: MAKER, kind: "member" });
  });

  test("another workspace's routine is not saved, nor one deleted", async () => {
    const id = await made(by(MAKER));
    expect(
      await store.saveAudited(
        randomUUID(),
        id,
        { instructions: "x", hiddenFromWriter: false },
        {
          principal: by(SAVER),
          receiptId: randomUUID(),
          operation: "save_routine_instructions",
          teamChangedAt: null,
        },
      ),
    ).toBeNull();
    await store.remove(id);
    expect(await saved(id, by(SAVER))).toBeNull();
  });

  test("an edit keeps its writer too", async () => {
    const id = await made(by(MAKER, "member"));
    await store.saveAudited(
      world.workspaceId,
      id,
      {
        instructions: "list last week's pull requests",
        hiddenFromWriter: false,
        name: "renamed",
      },
      {
        principal: by(SAVER, "guest"),
        receiptId: randomUUID(),
        operation: "edit_routine",
        teamChangedAt: null,
      },
    );
    expect(await kept(id)).toEqual({ by: SAVER, kind: "guest" });
  });
});

describe("whether a routine waits for its instructions to be saved", () => {
  test("by what was kept then", async () => {
    for (const [slack, hold] of [
      ["member", null],
      ["guest", "guest_instructions"],
      ["external", "writer_unconfirmed"],
      ["untold", "writer_unconfirmed"],
    ] as const) {
      const id = await made(by(MAKER, slack));
      // What they are said to be since does not undo it.
      await told(MAKER, "member");
      expect(await store.holdOf(id)).toBe(hold);
    }
  });

  test("by what the writer is now, when what was kept lets it run", async () => {
    const id = await made(by(MAKER, "member"));
    await told(MAKER, "guest");
    expect(await store.holdOf(id)).toBe("guest_instructions");
    await told(MAKER, "external");
    expect(await store.holdOf(id)).toBe("writer_unconfirmed");
    await told(MAKER, "member");
    expect(await store.holdOf(id)).toBeNull();
  });

  test("whatever the writer's role, until another member saves them as they are", async () => {
    await db
      .update(schema.memberships)
      .set({ role: "owner" })
      .where(eq(schema.memberships.userId, MAKER));
    await told(SAVER, "member");
    await told(MAKER, "external");
    const [onConsole, onSlack, before] = [
      await made(by(MAKER)),
      await made(by(MAKER, "member")),
      await older(MAKER),
    ];
    expect((await kept(onConsole))?.kind).toBe("external");
    for (const id of [onConsole, onSlack, before]) {
      expect(await store.holdOf(id)).toBe("writer_unconfirmed");
      expect(requesterSlackKindOf(await routineRequesterAuth(db, id))).toBe(
        "external",
      );
      await saved(id, by(SAVER));
      expect(await store.holdOf(id)).toBeNull();
      expect(requesterSlackKindOf(await routineRequesterAuth(db, id))).toBe(
        "member",
      );
    }
  });

  test("not once the writer left: what was kept answers", async () => {
    const id = await made(by(MAKER, "member"));
    await leaves(MAKER);
    expect(await store.holdOf(id)).toBeNull();
    expect(await routineRequesterAuth(db, id)).toEqual({
      method: "routine",
      slack_user_kind: "member",
    });
  });

  test("while the setting is on nothing waits, and a run still says whose word it is", async () => {
    await guests(true);
    for (const [slack, kind] of [
      ["guest", "guest"],
      ["external", "external"],
      ["untold", "unknown"],
    ] as const) {
      const id = await made(by(MAKER, slack));
      expect(await store.holdOf(id)).toBeNull();
      expect(requesterSlackKindOf(await routineRequesterAuth(db, id))).toBe(
        kind,
      );
    }
  });
});

describe("a routine from before that was kept", () => {
  test("a maker still here is what their accounts say", async () => {
    const id = await older(MAKER);
    expect(await store.holdOf(id)).toBe("writer_unconfirmed");
    await told(MAKER, "guest");
    expect(await store.holdOf(id)).toBe("guest_instructions");
    await told(MAKER, "member");
    expect(await store.holdOf(id)).toBeNull();
  });

  test("a maker who left is what was last told of them", async () => {
    const id = await older(MAKER);
    await leaves(MAKER);
    // On once and off again: with something told it does not matter.
    await guests(false);
    for (const [last, hold] of [
      ["guest", "guest_instructions"],
      ["member", null],
      ["external", "writer_unconfirmed"],
    ] as const) {
      await told(MAKER, last);
      expect(await store.holdOf(id)).toBe(hold);
    }
    await guests(undefined);
    await told(MAKER, "guest");
    expect(await store.holdOf(id)).toBe("guest_instructions");
  });

  test("a maker who left is what the app told last of them, with two apps in their team", async () => {
    const id = await older(MAKER);
    await leaves(MAKER);
    const second = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: second,
      workspaceId: world.workspaceId,
      appId: "A0SECOND",
      teamId,
    });
    const slackUserId = `U${MAKER.slice(0, 8).toUpperCase()}`;
    for (const [first, last, hold] of [
      ["member", "guest", "guest_instructions"],
      ["guest", "member", null],
    ] as const) {
      await db.delete(slackPeopleKinds);
      await db.insert(slackPeopleKinds).values([
        {
          installationId: world.installationId,
          slackUserId,
          kind: first,
          seenAt: new Date(Date.now() - 60_000),
        },
        {
          installationId: second,
          slackUserId,
          kind: last,
          seenAt: new Date(),
        },
      ]);
      expect(await store.holdOf(id)).toBe(hold);
    }
  });

  test("a maker who left told nothing waits where the setting was ever on", async () => {
    const id = await older(MAKER);
    await leaves(MAKER);
    await guests(undefined);
    expect(await store.holdOf(id)).toBeNull();
    await guests(true);
    // Off again now: that it once was on is what counts.
    await guests(false);
    expect(await store.holdOf(id)).toBe("writer_unconfirmed");
  });

  test("no maker named, as one who left told nothing", async () => {
    const id = await older(null);
    expect(await store.holdOf(id)).toBeNull();
    await guests(false);
    expect(await store.holdOf(id)).toBe("writer_unconfirmed");
  });

  test("a turn it started before stays its maker's, whoever saved it since", async () => {
    const id = await older(MAKER);
    const turnKind = (routineId: string | null) =>
      unkeptRoutineTurnKind(db, world.workspaceId, routineId);
    await told(SAVER, "member");
    await saved(id, by(SAVER));
    expect(await store.holdOf(id)).toBeNull();
    expect(await turnKind(id)).toBe("unknown");
    for (const kind of ["guest", "external", "member"] as const) {
      await told(MAKER, kind);
      expect(await turnKind(id)).toBe(kind);
    }
    // One whose routine is gone, or that names none, has no maker to ask of.
    for (const gone of [randomUUID(), "no-id", null]) {
      await guests(undefined);
      expect(await turnKind(gone)).toBe("member");
      await guests(false);
      expect(await turnKind(gone)).toBe("unknown");
    }
  });

  test("saving it makes it the saver's", async () => {
    const id = await older(MAKER);
    await told(SAVER, "member");
    await saved(id, by(SAVER));
    expect(await store.holdOf(id)).toBeNull();
    await leaves(MAKER);
    await guests(false);
    expect(await store.holdOf(id)).toBeNull();
  });
});
