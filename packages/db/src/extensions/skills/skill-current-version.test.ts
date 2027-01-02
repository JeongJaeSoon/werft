import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agents,
  authzDecisions,
  extensionAttachments,
  extensionBundles,
  receipts,
} from "../../schema.ts";
import { allowOf } from "../../testing/member-manage-allow.ts";
import { idOf, newWorkspaceAdmin, person } from "../../testing/people.ts";
import { createPostgresExtensionBundleStore } from "../bundles/extension-bundles.ts";

// Which version of an uploaded skill is current, and whom a change reaches.
// Two writers at once are in extension-bundles.integration.test.ts.

let client: PGlite;
let db: Database;
let admin: Caller;
let versions: string[];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterAll(async () => {
  await client.close();
});

const store = () => createPostgresExtensionBundleStore(db);

async function version(
  number: number,
  over: Partial<typeof extensionBundles.$inferInsert> = {},
): Promise<string> {
  const id = randomUUID();
  await db.insert(extensionBundles).values({
    id,
    workspaceId: admin.ownerId,
    name: "notes",
    digest: randomUUID().replaceAll("-", "").repeat(2),
    label: "notes",
    source: "upload",
    sizeBytes: 1,
    manifest: {
      schema: 1,
      slug: "notes",
      skills: [{ name: "notes", has_scripts: false }],
    },
    registeredBy: idOf(admin),
    review: "approved",
    ...(over.review === "pending"
      ? {}
      : { reviewedBy: idOf(admin), reviewedAt: new Date() }),
    version: number,
    ...over,
  });
  return id;
}

/** v1 to v3 approved, v3 current. */
beforeEach(async () => {
  admin = await newWorkspaceAdmin(db);
  versions = [
    await version(1),
    await version(2),
    await version(3, { current: true }),
  ];
});

const move = (from: number, to: string, principal = admin, name = "notes") =>
  store().revert({
    receiptId: randomUUID(),
    workspaceId: admin.ownerId,
    name,
    bundleId: to,
    seenBundleId: versions[from - 1] ?? "",
    principal,
  });

const current = async () =>
  (
    await db
      .select({ version: extensionBundles.version })
      .from(extensionBundles)
      .where(
        and(
          eq(extensionBundles.workspaceId, admin.ownerId),
          eq(extensionBundles.current, true),
        ),
      )
  ).map((row) => row.version);

test("goes back to any earlier approved version and forward again, a receipt each time", async () => {
  const [one = "", , three = ""] = versions;
  expect(await move(3, one)).toMatchObject({
    outcome: "reverted",
    from: { version: 3, current: false, review: "approved" },
    to: { version: 1, current: true },
  });
  expect(await current()).toEqual([1]);
  expect(await move(1, three)).toMatchObject({ outcome: "reverted" });
  expect(await current()).toEqual([3]);
  const written = await db
    .select({ operation: receipts.operation, result: receipts.result })
    .from(receipts)
    .where(eq(receipts.ownerId, admin.ownerId));
  expect(
    written
      .filter((row) => row.operation === "revert_extension")
      .map(({ result }) => {
        const { from, to } = result as Record<
          "from" | "to",
          { version: number }
        >;
        return [from.version, to.version];
      })
      .sort(),
  ).toEqual([
    [1, 3],
    [3, 1],
  ]);
});

test("a change made on another version than the current one, or to the same one, changes nothing", async () => {
  const [one = "", two = "", three = ""] = versions;
  expect(await move(2, one)).toEqual({ outcome: "moved" });
  expect(await move(3, three)).toEqual({ outcome: "moved" });
  expect(await current()).toEqual([3]);
  expect((await move(3, two)).outcome).toBe("reverted");
});

test("only an approved version of the skill that is not archived becomes current", async () => {
  const at = new Date();
  for (const [over, outcome] of [
    [{ review: "pending" }, "not_approved"],
    [{ review: "rejected" }, "not_approved"],
    [{ review: "superseded" }, "not_approved"],
    [{ archivedAt: at, archivedBy: idOf(admin) }, "archived"],
    [{ name: "other" }, "not_found"],
  ] as const) {
    const id = await version(4, over);
    expect([over, await move(3, id)]).toEqual([over, { outcome }]);
    await db.delete(extensionBundles).where(eq(extensionBundles.id, id));
  }
  expect(await move(3, randomUUID())).toEqual({ outcome: "not_found" });
  expect(await current()).toEqual([3]);
});

test("[보안] a member, and an owner of another workspace, change nothing", async () => {
  const [one = ""] = versions;
  const member = await person(db, admin.ownerId, "member");
  expect(await move(3, one, member)).toEqual({ outcome: "outranked" });
  const stranger = await newWorkspaceAdmin(db);
  expect(
    await store().revert({
      receiptId: randomUUID(),
      workspaceId: stranger.ownerId,
      name: "notes",
      bundleId: one,
      seenBundleId: versions[2] ?? "",
      principal: stranger,
    }),
  ).toEqual({ outcome: "not_found" });
  expect(await current()).toEqual([3]);
});

test("[보안] the audit record says a registrant's own review or retirement was refused, and another owner's allowed", async () => {
  const other = await person(db, admin.ownerId, "owner");
  const member = await person(db, admin.ownerId, "member");
  const waiting = await version(4, { review: "pending" });
  const kept = async (
    act: "review" | "archive",
    principal: Caller,
  ): Promise<[string, string, string | null][]> => {
    const requestId = randomUUID();
    const input = {
      receiptId: randomUUID(),
      workspaceId: admin.ownerId,
      bundleId: waiting,
      principal,
      decision: allowOf({
        workspaceId: admin.ownerId,
        actorUserId: idOf(principal),
        action: "workspace.manage",
        requestId,
      }),
    };
    const { outcome } = await (act === "review"
      ? store().review({ ...input, review: "approved" })
      : store().archive(input));
    const rows = await db
      .select({
        decision: authzDecisions.outcome,
        reason: authzDecisions.reasonCode,
      })
      .from(authzDecisions)
      .where(eq(authzDecisions.requestId, requestId));
    return rows.map((row) => [outcome, row.decision, row.reason]);
  };
  for (const act of ["review", "archive"] as const) {
    expect(await kept(act, admin)).toEqual([
      ["self_review", "deny", "self_review"],
    ]);
    expect(await kept(act, member)).toEqual([["outranked", "deny", "role"]]);
  }
  const [[outcome, decision] = []] = await kept("review", other);
  expect([outcome, decision]).toEqual(["reviewed", "allow"]);
});

test("names the agents that follow the skill apart from those set to one version", async () => {
  const [, two = ""] = versions;
  const [agent] = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(eq(agents.workspaceId, admin.ownerId));
  if (!agent) throw new Error("no agent");
  const attachment = {
    workspaceId: admin.ownerId,
    scope: "agent",
    agentId: agent.id,
    name: "notes",
    mode: "required",
    createdBy: idOf(admin),
  };
  const using = async () =>
    (await store().agentsUsing(admin.ownerId, idOf(admin))).get("notes");
  await db
    .insert(extensionAttachments)
    .values({ ...attachment, id: randomUUID(), follows: true });
  expect(await using()).toEqual([{ ...agent, pinnedVersionId: null }]);
  await db.delete(extensionAttachments);
  await db
    .insert(extensionAttachments)
    .values({ ...attachment, id: randomUUID(), bundleId: two });
  expect(await using()).toEqual([{ ...agent, pinnedVersionId: two }]);
});
