// While password sign-in is closed, a password is reset by the operator's
// command alone.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  loginSettings,
  passwordResets,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import {
  consumePasswordReset,
  issueOperatorPasswordReset,
  issuePasswordReset,
} from "./identity.ts";
import { checkPasswordReset } from "./password-reset-verdict.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let password: string;
let issuer: string;
/** Two owners and a member; whoever issues is the primary owner. */
let targets: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  issuer = idOf(await person(db, workspaceId, "owner"));
  targets = [];
  for (const role of ["owner", "owner", "member"] as const) {
    targets.push(idOf(await person(db, workspaceId, role)));
  }
  password = randomUUID();
  await db.update(users).set({ passwordHash: password });
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: issuer })
    .where(eq(workspaces.id, workspaceId));
  await db.update(loginSettings).set({ emergencyLoginUserId: issuer });
}, 60_000);

afterEach(async () => {
  await client.close();
});

const passwordLogin = (value: "on" | "emergency_only") =>
  db.update(loginSettings).set({ passwordLogin: value });

async function issue(userId: string) {
  const tokenHash = randomBytes(32);
  const { outcome } = await issuePasswordReset(db, {
    id: randomUUID(),
    workspaceId,
    userId,
    issuedBy: issuer,
    issuerPasswordHash: password,
    tokenHash,
    ttlMs: 60_000,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });
  return { outcome, tokenHash };
}

const use = (tokenHash: Uint8Array, passwordHash: string = randomUUID()) =>
  consumePasswordReset(db, {
    tokenHash,
    passwordHash,
    receiptId: randomUUID(),
    requestId: randomUUID(),
  });

const passwordOf = async (userId: string) =>
  (
    await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
  )[0]?.passwordHash;

test("a link opens, naming whether it is the primary owner's, until it is used, runs out or gives way to a newer one", async () => {
  const [first, second, third] = targets as [string, string, string];
  const { tokenHash: used } = await issue(first);
  const { tokenHash: replaced } = await issue(second);
  const { tokenHash: expired } = await issue(third);
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: first })
    .where(eq(workspaces.id, workspaceId));
  const answers = () =>
    Promise.all(
      [used, replaced, expired].map((hash) => checkPasswordReset(db, hash)),
    );
  expect(await answers()).toEqual([
    { primaryOwner: true },
    { primaryOwner: false },
    { primaryOwner: false },
  ]);

  await use(used);
  const { tokenHash: newer } = await issue(second);
  await db
    .update(passwordResets)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(passwordResets.userId, third));
  expect(await answers()).toEqual([null, null, null]);
  for (const hash of [used, replaced, expired]) {
    expect(await use(hash)).toBeNull();
  }
  expect(await checkPasswordReset(db, newer)).toEqual({ primaryOwner: false });
});

describe("while password sign-in is closed", () => {
  test("no owner issues a reset link, whoever it is for", async () => {
    await passwordLogin("emergency_only");
    for (const userId of targets) {
      expect((await issue(userId)).outcome).toBe("password_closed");
    }
    expect(await db.$count(passwordResets)).toBe(0);
  });

  test("nor for the primary owner, whose refused link is still recorded", async () => {
    await db
      .update(workspaces)
      .set({ primaryOwnerUserId: targets[0] })
      .where(eq(workspaces.id, workspaceId));
    await passwordLogin("emergency_only");
    expect((await issue(targets[0] as string)).outcome).toBe("password_closed");
    expect(
      await db
        .select({ status: receipts.status, result: receipts.result })
        .from(receipts)
        .where(eq(receipts.operation, "issue_password_reset")),
    ).toEqual([{ status: "failed", result: { reason_code: "primary_owner" } }]);
  });

  test("a link an owner issued before sets no password, and does once it is open again", async () => {
    const links: { userId: string; tokenHash: Uint8Array }[] = [];
    for (const userId of targets) {
      const { outcome, tokenHash } = await issue(userId);
      expect(outcome).toBe("issued");
      links.push({ userId, tokenHash });
    }
    await passwordLogin("emergency_only");
    for (const { userId, tokenHash } of links) {
      expect(await use(tokenHash)).toBeNull();
      expect((await passwordOf(userId)) === password).toBe(true);
    }
    await passwordLogin("on");
    for (const { userId, tokenHash } of links) {
      const changed = randomUUID();
      expect(await use(tokenHash, changed)).not.toBeNull();
      expect((await passwordOf(userId)) === changed).toBe(true);
    }
  });

  test("the operator's link sets a password", async () => {
    await passwordLogin("emergency_only");
    const [user] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, issuer));
    const tokenHash = randomBytes(32);
    expect(
      await issueOperatorPasswordReset(db, {
        id: randomUUID(),
        email: user?.email ?? "",
        tokenHash,
        ttlMs: 60_000,
        receiptId: randomUUID(),
      }),
    ).toMatchObject({ outcome: "issued", userId: issuer });
    const changed = randomUUID();
    expect(await use(tokenHash, changed)).not.toBeNull();
    expect((await passwordOf(issuer)) === changed).toBe(true);
  });
});
