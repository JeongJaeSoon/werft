import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { leftWithoutAdmin } from "../control-shared.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";

const REFUSED = /would be left with no live admin/;

type PgError = { code?: string; constraint?: string; message?: string };
const refusal = (write: Promise<unknown>): Promise<PgError | null> =>
  write.then(
    () => null,
    (error: PgError) => error,
  );

async function newPerson(client: PGlite): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'p')",
    [id, `${id}@example.invalid`],
  );
  return id;
}

async function newWorkspace(client: PGlite): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [id, `ws-${id.slice(0, 8)}`],
  );
  return id;
}

describe("the owner role merges into admin", () => {
  let client: PGlite;
  let ws: string;
  const people: Record<string, string> = {};

  beforeAll(async () => {
    const files = (await readdir(MIGRATIONS_FOLDER))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    // Found by name, so a renumbered migration still runs.
    const merge = files.find((name) =>
      name.endsWith("_merge_owner_into_admin.sql"),
    );
    if (!merge) throw new Error("merge_owner_into_admin migration missing");
    client = new PGlite();
    // As migrate() runs them on PGlite: in a transaction, a concurrent
    // index build made a plain one.
    const apply = async (file: string) => {
      const text = await Bun.file(join(MIGRATIONS_FOLDER, file)).text();
      await client.exec("BEGIN");
      for (const statement of text.split("--> statement-breakpoint")) {
        if (statement.trim().length === 0) continue;
        await client.exec(
          statement.replaceAll(/\bINDEX CONCURRENTLY\b/g, "INDEX"),
        );
      }
      await client.exec("COMMIT");
    };
    for (const file of files.filter((name) => name < merge)) await apply(file);
    ws = await newWorkspace(client);
    for (const [key, role, off] of [
      ["owner", "owner", false],
      ["offOwner", "owner", true],
      ["admin", "admin", false],
      ["member", "member", false],
    ] as const) {
      people[key] = await newPerson(client);
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role, disabled_at) VALUES ($1, $2, $3, $4)",
        [ws, people[key], role, off ? new Date() : null],
      );
    }
    for (const role of ["owner", "member"]) {
      await client.query(
        "INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 day')",
        [
          randomUUID(),
          ws,
          `${role}@example.invalid`,
          role,
          new Uint8Array([role.length]),
          people.owner,
        ],
      );
    }
    await client.query(
      "INSERT INTO setup_links (token_hash, expires_at, epoch) VALUES ($1, now() + interval '1 hour', 1)",
      [new Uint8Array([1])],
    );
    await apply(merge);
  }, 300_000);

  afterAll(async () => {
    await client?.close();
  });

  test("every owner row, membership or invite, is an admin row after it", async () => {
    const roles = await client.query<{ user_id: string; role: string }>(
      "SELECT user_id, role FROM memberships WHERE workspace_id = $1",
      [ws],
    );
    expect(
      Object.fromEntries(roles.rows.map((row) => [row.user_id, row.role])),
    ).toEqual({
      [people.owner as string]: "admin",
      [people.offOwner as string]: "admin",
      [people.admin as string]: "admin",
      [people.member as string]: "member",
    });
    const invites = await client.query<{ email: string; role: string }>(
      "SELECT email, role FROM invites WHERE workspace_id = $1 ORDER BY email",
      [ws],
    );
    expect(invites.rows).toEqual([
      { email: "member@example.invalid", role: "member" },
      { email: "owner@example.invalid", role: "admin" },
    ]);
  });

  test("no setup link survives it", async () => {
    const links = await client.query("SELECT 1 FROM setup_links");
    expect(links.rows).toEqual([]);
  });

  test("the role checks refuse owner from then on", async () => {
    const membership = await refusal(
      client.query(
        "UPDATE memberships SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2",
        [ws, people.member],
      ),
    );
    expect(membership?.constraint).toBe("memberships_role_check");
    const invite = await refusal(
      client.query(
        "UPDATE invites SET role = 'owner' WHERE workspace_id = $1",
        [ws],
      ),
    );
    expect(invite?.constraint).toBe("invites_role_check");
  });
});

describe("every workspace keeps a live admin", () => {
  let client: PGlite;

  beforeAll(async () => {
    client = await migratedPGlite();
  });
  afterAll(async () => {
    await client?.close();
  });

  async function person(
    workspaceId: string,
    role: "admin" | "member",
    state: { membershipOff?: boolean; suspended?: boolean } = {},
  ): Promise<string> {
    const userId = await newPerson(client);
    // Suspended before joining, so the suspension takes nobody's admin away.
    if (state.suspended) {
      await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
        userId,
      ]);
    }
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role, disabled_at) VALUES ($1, $2, $3, $4)",
      [workspaceId, userId, role, state.membershipOff ? new Date() : null],
    );
    return userId;
  }

  const liveAdmins = async (workspaceId: string) =>
    (
      await client.query<{ user_id: string }>(
        "SELECT m.user_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.role = 'admin' AND m.disabled_at IS NULL AND u.disabled_at IS NULL ORDER BY m.user_id",
        [workspaceId],
      )
    ).rows.map((row) => row.user_id);

  const takeAway: Array<
    [string, (ws: string, userId: string) => string, string]
  > = [
    [
      "demoting",
      () =>
        "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
      "memberships_keep_admin_update",
    ],
    [
      "turning the membership off",
      () =>
        "UPDATE memberships SET disabled_at = now() WHERE workspace_id = $1 AND user_id = $2",
      "memberships_keep_admin_update",
    ],
    [
      "deleting the membership",
      () => "DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2",
      "memberships_keep_admin_delete",
    ],
    [
      "suspending the account",
      () =>
        "UPDATE users SET disabled_at = now() WHERE id = $2 AND $1::uuid IS NOT NULL",
      "users_keep_admin",
    ],
    [
      "replacing the account row with a suspended copy",
      () =>
        "WITH gone AS (DELETE FROM users WHERE id = $2 AND $1::uuid IS NOT NULL RETURNING *) INSERT INTO users SELECT (jsonb_populate_record(NULL::users, to_jsonb(gone) || jsonb_build_object('disabled_at', now()))).* FROM gone",
      "users_keep_admin_insert",
    ],
  ];

  for (const [what, write, constraint] of takeAway) {
    test(`${what} of the last live admin is refused at commit, and ${what} of one of two is not`, async () => {
      const ws = await newWorkspace(client);
      const last = await person(ws, "admin");
      await person(ws, "member");
      // Neither counts: a membership that is off, a suspended account.
      await person(ws, "admin", { membershipOff: true });
      await person(ws, "admin", { suspended: true });
      const refused = await refusal(client.query(write(ws, last), [ws, last]));
      expect(refused?.code).toBe("23514");
      expect(refused?.constraint).toBe(constraint);
      expect(refused?.message).toMatch(REFUSED);
      // The store answers last_admin for it.
      expect(leftWithoutAdmin(refused)).toBe(true);
      expect(await liveAdmins(ws)).toEqual([last]);

      const other = await person(ws, "admin");
      await client.query(write(ws, last), [ws, last]);
      expect(await liveAdmins(ws)).toEqual([other]);
    });
  }

  test("one transaction may hand the last admin's place to another", async () => {
    const ws = await newWorkspace(client);
    const last = await person(ws, "admin");
    const next = await person(ws, "member");
    await client.transaction(async (tx) => {
      await tx.query(
        "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
        [ws, last],
      );
      await tx.query(
        "UPDATE memberships SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2",
        [ws, next],
      );
    });
    expect(await liveAdmins(ws)).toEqual([next]);
  });

  test("a write that brings a workspace from no live admin to one is never refused", async () => {
    const ws = await newWorkspace(client);
    const member = await person(ws, "member");
    const off = await person(ws, "admin", { membershipOff: true });
    const suspended = await person(ws, "admin", { suspended: true });
    expect(await liveAdmins(ws)).toEqual([]);
    for (const [sql, userId] of [
      // Recovery promotes, turns a membership back on, or lifts a suspension.
      [
        "UPDATE memberships SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2",
        member,
      ],
      [
        "UPDATE memberships SET disabled_at = NULL WHERE workspace_id = $1 AND user_id = $2",
        off,
      ],
      [
        "UPDATE users SET disabled_at = NULL WHERE id = $2 AND $1::uuid IS NOT NULL",
        suspended,
      ],
    ] as const) {
      await client.query(sql, [ws, userId]);
    }
    expect((await liveAdmins(ws)).sort()).toEqual(
      [member, off, suspended].sort(),
    );
    // Bootstrap inserts the first admin of a new workspace.
    const fresh = await newWorkspace(client);
    expect(await liveAdmins(fresh)).toEqual([]);
    const first = await person(fresh, "admin");
    expect(await liveAdmins(fresh)).toEqual([first]);
  });

  test("a suspension counts every workspace the account is a live admin of", async () => {
    const kept = await newWorkspace(client);
    const alone = await newWorkspace(client);
    const both = await person(kept, "admin");
    await person(kept, "admin");
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
      [alone, both],
    );
    const suspend = () =>
      client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
        both,
      ]);
    const refused = await refusal(suspend());
    expect(refused?.constraint).toBe("users_keep_admin");
    expect(refused?.message).toContain(alone);
    await person(alone, "admin");
    await suspend();
    expect(await liveAdmins(alone)).not.toContain(both);
  });

  test("a suspension is not stopped where the account is no admin, even if nobody is", async () => {
    const kept = await newWorkspace(client);
    const empty = await newWorkspace(client);
    await person(kept, "admin");
    const member = await person(kept, "member");
    // Its only admin was suspended before the trigger could refuse that.
    await person(empty, "admin", { suspended: true });
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [empty, member],
    );
    await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
      member,
    ]);
    expect(await liveAdmins(empty)).toEqual([]);
  });

  test("a write that can take a live admin away is refused outside READ COMMITTED", async () => {
    // There the count would read the transaction's snapshot, not what the
    // writer it waited for committed.
    for (const level of ["REPEATABLE READ", "SERIALIZABLE"]) {
      const ws = await newWorkspace(client);
      const one = await person(ws, "admin");
      await person(ws, "admin");
      const refused = await refusal(
        client.transaction(async (tx) => {
          await tx.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
          await tx.query(
            "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
            [ws, one],
          );
        }),
      );
      expect({ level, code: refused?.code }).toEqual({ level, code: "25000" });
      expect(await liveAdmins(ws)).toContain(one);
    }
    // An account in no workspace takes no admin away, whatever the isolation.
    const loner = await newPerson(client);
    await client.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await tx.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
        loner,
      ]);
    });
  });

  test("a workspace deleted in the same transaction is not counted", async () => {
    const ws = await newWorkspace(client);
    await person(ws, "admin");
    await person(ws, "member");
    await client.transaction(async (tx) => {
      await tx.query("DELETE FROM memberships WHERE workspace_id = $1", [ws]);
      await tx.query("DELETE FROM workspaces WHERE id = $1", [ws]);
    });
    const left = await client.query("SELECT 1 FROM workspaces WHERE id = $1", [
      ws,
    ]);
    expect(left.rows).toEqual([]);
  });
});
