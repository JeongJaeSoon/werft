import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { credentialBindings, receipts, users, workspaces } from "../schema.ts";
import {
  bindCredentialRef,
  releaseCredentialRefs,
} from "./credential-bindings.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
const userId = randomUUID();

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await db.insert(users).values({
    id: userId,
    email: "admin@example.invalid",
    passwordHash: "x",
    displayName: "admin",
  });
});

afterEach(async () => {
  await client.close();
});

async function workspace() {
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: id, name: id });
  return id;
}

// A row an earlier release wrote when it connected a name to an agent.
async function heldByAgent(workspaceId: string, agentId: string) {
  await db.insert(credentialBindings).values({
    id: randomUUID(),
    workspaceId,
    credentialRef: "notion-token",
    target: "agent",
    targetId: agentId,
    boundBy: userId,
  });
}

const liveOf = async (workspaceId: string) =>
  (
    await db
      .select()
      .from(credentialBindings)
      .where(eq(credentialBindings.workspaceId, workspaceId))
      .orderBy(credentialBindings.target)
  ).map(({ target, targetId, revokedAt }) => ({
    target,
    targetId,
    live: revokedAt === null,
  }));

test("an identity takes a name an agent of its workspace still holds, and the release is recorded", async () => {
  const here = await workspace();
  const elsewhere = await workspace();
  const [agentId, otherAgentId, identityId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await heldByAgent(here, agentId);
  await heldByAgent(elsewhere, otherAgentId);
  const admin = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: here,
      role: "admin",
      scopes: [...scopesForRole("admin")],
    },
    { kind: "web" },
    randomUUID(),
  );

  const bind = (identity: string) =>
    db.transaction((tx) =>
      bindCredentialRef(tx, {
        principal: admin,
        workspaceId: here,
        credentialRef: "notion-token",
        identityId: identity,
        boundBy: userId,
      }),
    );

  expect(await bind(identityId)).toBe("bound");
  expect(await bind(randomUUID())).toBe("ref_in_use");
  expect(await liveOf(here)).toEqual([
    { target: "agent", targetId: agentId, live: false },
    { target: "agent_identity", targetId: identityId, live: true },
  ]);
  expect(await liveOf(elsewhere)).toEqual([
    { target: "agent", targetId: otherAgentId, live: true },
  ]);
  expect(
    await db
      .select({
        operation: receipts.operation,
        actor: receipts.actor,
        targetRef: receipts.targetRef,
        result: receipts.result,
      })
      .from(receipts),
  ).toEqual([
    {
      operation: "unbind_credential",
      actor: expect.objectContaining({ actor_user_id: userId }),
      targetRef: {
        resource: { kind: "agent", id: agentId },
        workspace_id: here,
      },
      result: {
        credential_ref: "notion-token",
        agent_identity_id: identityId,
      },
    },
  ]);

  const release = (identity: string) =>
    db.transaction((tx) =>
      releaseCredentialRefs(tx, { workspaceId: here, identityId: identity }),
    );
  await release(randomUUID());
  expect(await bind(randomUUID())).toBe("ref_in_use");
  await release(identityId);
  expect(await bind(randomUUID())).toBe("bound");
});
