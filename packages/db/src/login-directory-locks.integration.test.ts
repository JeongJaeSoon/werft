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
import { findPgError } from "./control-shared.ts";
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

  /** Until so many other connections wait for a lock. */
  async function somebodyWaits(many = 1) {
    for (let tries = 0; tries < 400; tries += 1) {
      const waiting = rowsOf<{ pid: number }>(
        await db.execute(sql`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`),
      );
      if (waiting.length >= many) return;
      await Bun.sleep(25);
    }
    throw new Error("nobody waited");
  }

  const enable = (who: Caller, scope: "membership" | "account") =>
    createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(admin)),
      actor: acting(admin),
      userId: idOf(who),
      scope,
      disabled: false,
      reason: null,
      receiptId: randomUUID(),
    });

  /** Ends it; the one PostgreSQL stopped for the other's sake goes `again`. */
  const orAgain = (first: Promise<unknown>, again: () => Promise<unknown>) =>
    first.catch(async (error) => {
      if (!findPgError(error, "40P01")) throw error;
      return { again };
    });
  async function bothEnd(...both: ReturnType<typeof orAgain>[]) {
    for (const ended of await Promise.all(both)) {
      const { again } = (ended ?? {}) as { again?: () => Promise<unknown> };
      await again?.();
    }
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

  test.each([
    ["their address", true, "address_held"],
    ["the new account's id", false, "rejected"],
  ])(
    "of two sign-ins at once by %s as a member an owner turned on, one is joined",
    async (_by, byAddress, refused) => {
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
      await enable(who, "membership");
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
            accountId: byAddress ? null : "e-2",
            email: byAddress ? email : null,
            displayName: "Kim",
            jitRole: "member",
            ownsEmail: byAddress,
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
      let both: Promise<string>[] = [];
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT id FROM users WHERE id = ${idOf(who)}::uuid FOR UPDATE`,
        );
        both = [signIn("s-1"), signIn("s-2")];
        await somebodyWaits(2);
      });
      expect((await Promise.all(both)).sort()).toEqual([refused, "signed_in"]);
    },
    60_000,
  );

  test("an account listed anew as an owner turns the member on is theirs in the end", async () => {
    const { store, providerId, add, says } = await directory(
      db,
      key,
      admin,
      "scim",
    );
    const who = await person(db, w.workspaceId, "member");
    const email = addressOf(who);
    const said = account({ externalId: "e-1", userName: email });
    const old = await add(said);
    await store.removePerson(providerId, old);
    // Taken first by whoever takes the member's accounts in order.
    await db.execute(sql`
      UPDATE login_directory_people
      SET id = '00000000-0000-4000-8000-000000000001' WHERE id = ${old}::uuid`);
    const both: ReturnType<typeof orAgain>[] = [];
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`login-email:${email}`}))`,
      );
      both.push(orAgain(add(said), () => store.actOnNews()));
      await somebodyWaits(1);
      const on = () => enable(who, "membership");
      both.push(orAgain(on(), on));
      await somebodyWaits(2);
    });
    await bothEnd(...both);
    expect(await accessOf(db, who)).toBe("in");
    const { people } = await store.listPeople({
      providerId,
      filter: null,
      offset: 0,
      limit: 10,
    });
    expect(people).toHaveLength(1);
    await says(people[0]?.id ?? "", false);
    expect(await accessOf(db, who)).toBe("disabled:login_provider");
  }, 60_000);

  test("an account given another id as an owner turns the person's own on: both hold in the end", async () => {
    const { store, providerId, add } = await directory(db, key, admin, "scim");
    const who = await person(db, w.workspaceId, "member");
    const email = addressOf(who);
    const id = await add(account({ externalId: "e-1", userName: email }));
    await db.execute(
      sql`UPDATE users SET disabled_at = now() WHERE id = ${idOf(who)}::uuid`,
    );
    await db.execute(sql`
      CREATE FUNCTION slow_keep() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN PERFORM pg_sleep(2); RETURN NEW; END $$`);
    await db.execute(sql`
      CREATE TRIGGER slow_keep BEFORE INSERT ON login_directory_people
      FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL)
      EXECUTE FUNCTION slow_keep()`);
    try {
      const change = () =>
        store.changePerson(providerId, id, () =>
          account({ externalId: "e-2", userName: email }),
        );
      const on = () => enable(who, "account");
      const changed = orAgain(change(), change);
      await Bun.sleep(500);
      await bothEnd(changed, orAgain(on(), on));
    } finally {
      await db.execute(sql`DROP TRIGGER slow_keep ON login_directory_people`);
      await db.execute(sql`DROP FUNCTION slow_keep()`);
    }
    expect((await store.findPerson(providerId, id))?.externalId).toBe("e-2");
    const [user] = rowsOf<{ off: boolean }>(
      await db.execute(sql`
        SELECT disabled_at IS NOT NULL AS off FROM users
        WHERE id = ${idOf(who)}::uuid`),
    );
    expect(user).toEqual({ off: false });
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
