import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { credentialBindings, users, workspaces } from "../schema.ts";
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

const bind = (workspaceId: string, identityId: string) =>
  db.transaction((tx) =>
    bindCredentialRef(tx, {
      workspaceId,
      credentialRef: "slack-bot",
      identityId,
      boundBy: userId,
    }),
  );
const release = (workspaceId: string, identityId: string) =>
  db.transaction((tx) =>
    releaseCredentialRefs(tx, { workspaceId, identityId }),
  );

test("a name one identity holds is no other's in the workspace until it is released", async () => {
  const [here, elsewhere] = [await workspace(), await workspace()];
  const identityId = randomUUID();

  expect(await bind(here, identityId)).toBe("bound");
  expect(await bind(here, randomUUID())).toBe("ref_in_use");
  expect(await bind(elsewhere, randomUUID())).toBe("bound");

  await release(here, randomUUID());
  expect(await bind(here, randomUUID())).toBe("ref_in_use");
  await release(here, identityId);
  expect(await bind(here, randomUUID())).toBe("bound");
});

test("the database refuses a second holder and any target but an identity", async () => {
  const workspaceId = await workspace();
  await bind(workspaceId, randomUUID());
  const insert = (target: string, credentialRef: string) =>
    db
      .insert(credentialBindings)
      .values({
        id: randomUUID(),
        workspaceId,
        credentialRef,
        target,
        targetId: randomUUID(),
        boundBy: userId,
      })
      .then(
        () => null,
        (error: Error) => String(error.cause),
      );
  expect(await insert("agent_identity", "slack-bot")).toContain(
    "bound to another target kind",
  );
  expect(await insert("agent", "notion-token")).toContain(
    "credential_bindings_target_check",
  );
  expect(await insert("agent_identity", "notion-token")).toBeNull();
});
