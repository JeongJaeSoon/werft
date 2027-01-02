import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { UsageError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  LOGIN_RECOVERY_EXIT,
  parseLoginRecoveryCommand,
  runLoginRecovery,
} from "./login-recovery.ts";

describe("login-recovery arguments", () => {
  test("each command is read with the one option it takes", () => {
    const id = randomUUID();
    expect(parseLoginRecoveryCommand(["status"])).toEqual({
      command: "status",
    });
    expect(parseLoginRecoveryCommand(["enable-password"])).toEqual({
      command: "enable-password",
    });
    expect(
      parseLoginRecoveryCommand(["disable-provider", "--id", id.toUpperCase()]),
    ).toEqual({ command: "disable-provider", target: { id } });
    expect(parseLoginRecoveryCommand(["disable-provider", "--all"])).toEqual({
      command: "disable-provider",
      target: "all",
    });
    expect(
      parseLoginRecoveryCommand([
        "reset-password",
        "--email",
        "Owner@Example.com",
      ]),
    ).toEqual({ command: "reset-password", email: "owner@example.com" });
  });

  test("anything else is a usage error", () => {
    const id = randomUUID();
    for (const argv of [
      [],
      ["unlock"],
      ["status", "extra"],
      ["status", "--all"],
      ["enable-password", "--email", "owner@example.com"],
      ["disable-provider"],
      ["disable-provider", "--id", id, "--all"],
      ["disable-provider", "--id", "not-a-uuid"],
      ["disable-provider", "--email", "owner@example.com"],
      ["reset-password"],
      ["reset-password", "--email", "not an address"],
      ["reset-password", "--id", id],
      ["status", "--force"],
      ["disable-provider", "--id"],
    ]) {
      expect(() => parseLoginRecoveryCommand(argv)).toThrow(UsageError);
    }
  });

  test("a usage error, and a missing DATABASE_URL, exit 2 with nothing on stdout and no database opened", async () => {
    for (const [argv, said] of [
      [["unlock"], "Usage:"],
      [["status"], "DATABASE_URL is required"],
    ] as const) {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runLoginRecovery([...argv], {
        env: {},
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        openDatabase: () => {
          throw new Error("opened");
        },
      });
      expect(code).toBe(LOGIN_RECOVERY_EXIT.usage);
      expect(out).toEqual([]);
      expect(err.join("\n")).toContain(said);
    }
  });

  test("reset-password prints the whole link, and while passwords are closed none for a blocked owner", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, {
      schema: tables,
    }) as unknown as schema.Database;
    const [workspaceId, userId, primaryId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const email = `${userId}@example.com`;
    await db.insert(schema.users).values([
      { id: userId, email, displayName: "O" },
      {
        id: primaryId,
        email: `${primaryId}@example.com`,
        displayName: "P",
        passwordHash: "unused",
      },
    ]);
    await db
      .insert(schema.workspaces)
      .values({ id: workspaceId, slug: "acme", name: "Acme" });
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId, role: "owner" });
    await db.update(schema.loginSettings).set({
      passwordLogin: "emergency_only",
      emergencyLoginUserId: primaryId,
    });
    const run = async () => {
      const out: string[] = [];
      const code = await runLoginRecovery(
        ["reset-password", "--email", email],
        {
          env: {
            DATABASE_URL: "unused",
            CONSOLE_ORIGIN: "https://werft.example.com",
          },
          out: (line) => out.push(line),
          err: () => {},
          openDatabase: async () => ({ db, close: async () => {} }),
        },
      );
      return { code, line: JSON.parse(out.join("")) };
    };
    try {
      const { code, line } = await run();
      expect(code).toBe(LOGIN_RECOVERY_EXIT.ok);
      expect(line.link).toBe(
        `https://werft.example.com/password#reset=${line.token}`,
      );
      await db
        .update(schema.memberships)
        .set({ blockedAt: new Date(), blockedVia: "slack" });
      expect(await run()).toMatchObject({
        code: LOGIN_RECOVERY_EXIT.blocked,
        line: {
          outcome: "blocked",
          next: expect.stringContaining("Another owner has to unblock them"),
        },
      });
    } finally {
      await client.close();
    }
  });

  test("an unexpected error exits 1 and says only its name", async () => {
    const err: string[] = [];
    const code = await runLoginRecovery(["status"], {
      env: { DATABASE_URL: "postgresql://db.example.invalid/werft" },
      out: () => {},
      err: (line) => err.push(line),
      openDatabase: () =>
        Promise.reject(new Error("connect to db.example.invalid refused")),
    });
    expect(code).toBe(LOGIN_RECOVERY_EXIT.unexpected);
    expect(err).toEqual(["login-recovery: unexpected error: Error"]);
  });
});
