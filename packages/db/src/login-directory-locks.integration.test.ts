// Whoever changes a followed provider's accounts takes the provider's row, then
// how it is followed, then the accounts. Two of them at once wait in line.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { type Caller, SecretKey } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { signInWithExternalIdentity } from "./access-control/identity.ts";
import { lockedProvider, unfollow } from "./access-control/login-providers.ts";
import { createPostgresMemberStore } from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { rowsOf } from "./statement-rows.ts";
import {
  type DepartingMember,
  departingMember,
} from "./testing/departing-member.ts";
import {
  accessOf,
  account,
  addressOf,
  directory,
  google,
  makePrimary,
} from "./testing/login-directory.ts";
import { allowFor } from "./testing/member-manage-allow.ts";
import { acting, idOf, person } from "./testing/people.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

integration("a followed provider's accounts", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let w: DepartingMember;
  let admin: Caller;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "login_directory_locks" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema }) as unknown as Database;
    w = await departingMember(db, key);
    admin = w.admin;
    await makePrimary(db, admin);
  }, 120_000);
  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** Until another connection waits for a lock. */
  async function somebodyWaits() {
    for (let tries = 0; tries < 400; tries += 1) {
      const waiting = rowsOf<{ pid: number }>(
        await db.execute(sql`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`),
      );
      if (waiting.length > 0) return;
      await Bun.sleep(25);
    }
    throw new Error("nobody waited");
  }

  test("what it says is acted on after whoever stops following it, and changes nobody", async () => {
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const id = await add(account({ userName: addressOf(w.member) }));
    await db.execute(sql`
      CREATE FUNCTION refuse_invite_change() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'cut off midway'; END $$`);
    await db.execute(sql`
      CREATE TRIGGER refuse_invite_change BEFORE UPDATE ON invites
      FOR EACH ROW EXECUTE FUNCTION refuse_invite_change()`);
    await expect(store.removePerson(providerId, id)).rejects.toThrow();
    await db.execute(sql`DROP TRIGGER refuse_invite_change ON invites`);

    let acting: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await lockedProvider(tx as unknown as Database, providerId);
      acting = store.actOnNews();
      await somebodyWaits();
      await unfollow(tx as unknown as Database, providerId);
    });
    await acting;
    expect(await accessOf(db, w.member)).toBe("in");
  }, 60_000);

  test("of two sign-ins at once as a member an owner turned on, one is joined", async () => {
    const { store, provider, providerId, add } = await directory(
      db,
      key,
      admin,
      "scim",
    );
    const who = await person(db, w.workspaceId, "member");
    const email = addressOf(who);
    await store.removePerson(
      providerId,
      await add(account({ externalId: "e-1", userName: email })),
    );
    await add(account({ externalId: "e-2", userName: email }));
    await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: idOf(who),
      scope: "membership",
      disabled: false,
      reason: null,
      receiptId: randomUUID(),
    });
    const signIn = async (subject: string) =>
      (
        await signInWithExternalIdentity(db, {
          provider: {
            id: provider.id,
            configRevision: provider.configRevision,
          },
          kind: "oidc",
          issuer: provider.issuer,
          subject,
          email,
          displayName: "Kim",
          jitRole: "member",
          ownsEmail: true,
          newUserId: randomUUID(),
          newLoginMethodId: randomUUID(),
          receiptId: randomUUID(),
          requestId: randomUUID(),
          session: {
            id: randomUUID(),
            tokenHash: randomBytes(32),
            ttlMs: 3_600_000,
            userAgent: null,
            maxLive: 5,
          },
        })
      ).outcome;
    const both = await Promise.all([signIn("s-1"), signIn("s-2")]);
    expect(both.sort()).toEqual(["address_held", "signed_in"]);
  }, 60_000);

  test("two checks at once are taken one after the other", async () => {
    const { hears } = await directory(db, key, admin, "google");
    const people = await Promise.all(
      Array.from({ length: 4 }, () => person(db, w.workspaceId, "member")),
    );
    const said = (active: boolean) =>
      hears(
        ...people.map((who, at) => google(`g-${at}`, [addressOf(who)], active)),
      );
    await said(true);
    for (const active of [false, true, false]) {
      await Promise.all([said(active), said(active), said(active)]);
      for (const who of people) {
        expect(await accessOf(db, who)).toBe(
          active ? "in" : "disabled:login_provider",
        );
      }
    }
  }, 60_000);
});
