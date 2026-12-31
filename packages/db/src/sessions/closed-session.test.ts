import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import {
  claimedSession,
  newPartitionedSession,
  sessionRow,
} from "../testing/sessions.ts";
import { TEST_MODEL, testSessionCatalog } from "../testing/spec-pins.ts";
import { closeAtomic, IDLE_RULE, PULL_REQUEST_EVENT } from "./close-control.ts";
import { closeWithoutSurface } from "./close-participation.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

type Closer = Parameters<typeof closeAtomic>[1]["by"];

async function close(sessionId: string, by: Closer) {
  const { ownerId, revision } = await sessionRow(db, sessionId);
  const closed = await closeAtomic(db, {
    principal: { ownerId },
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: "task_close",
    expectedRevision: revision,
    reason: null,
    now: new Date(),
    work: closeWithoutSurface,
    ...(by === undefined ? {} : { by }),
    taskClosedReason: "completed",
  });
  return closed.outcome === "accepted" ? closed.into : closed.outcome;
}

/** What the list and the detail both answer: the detail extends the summary. */
async function shown(sessionId: string) {
  const { ownerId } = await sessionRow(db, sessionId);
  const session = await createPostgresSessionReader(db).getSession(
    ownerId,
    sessionId,
  );
  return {
    admission: session?.admission_state,
    status: session?.status,
    unfinished: session?.closed_unfinished,
  };
}

const closedAs = (unfinished: boolean) =>
  ({
    admission: "closed",
    // The stored status stays what it was before the field.
    status: "stopped",
    unfinished,
  }) as const;

describe("closed_unfinished", () => {
  test.each([
    ["failed", "active", PULL_REQUEST_EVENT, true],
    ["failed", "recovery_required", PULL_REQUEST_EVENT, true],
    ["failed", "recovery_required", IDLE_RULE, true],
    // Stopped by its operator with a turn's outcome unknown: still undecided.
    ["stopped", "recovery_required", IDLE_RULE, true],
    ["idle", "paused", PULL_REQUEST_EVENT, false],
    // A person's close says finished, whatever it was at.
    ["failed", "paused", undefined, false],
  ] as const)(
    "a session at %s and %s closed by %s",
    async (status, admissionState, by, unfinished) => {
      const { sessionId } = await newPartitionedSession(db, "1");
      await db
        .update(sessions)
        .set({ status, admissionState })
        .where(eq(sessions.id, sessionId));
      await db
        .update(schema.turns)
        .set({ status: "cancelled" })
        .where(eq(schema.turns.sessionId, sessionId));
      expect((await shown(sessionId)).unfinished).toBe(false);
      expect(await close(sessionId, by)).toBe("closed");
      expect(await shown(sessionId)).toEqual(closedAs(unfinished));
    },
  );

  test("an owner's end of a departed member's failed session is a person's", async () => {
    const { sessionId } = await newPartitionedSession(db, "1");
    await db
      .update(sessions)
      .set({
        status: "failed",
        admissionState: "recovery_required",
        takeoverRequiredAt: new Date(),
      })
      .where(eq(sessions.id, sessionId));
    const { ownerId, revision } = await sessionRow(db, sessionId);
    const reason = "The member left";
    const ended = await createPostgresSessionControl(db).terminateAtomic({
      principal: { ownerId },
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: "admin_end",
      expectedRevision: revision,
      reason,
      adminReason: reason,
      now: new Date(),
    });
    expect(ended.outcome).toBe("accepted");
    expect(await shown(sessionId)).toEqual(closedAs(false));
  });

  // The turn the worker finishes while it drains is the one that tells.
  test.each([
    [PULL_REQUEST_EVENT, "failed", true],
    [PULL_REQUEST_EVENT, "completed", false],
    [undefined, "failed", false],
  ] as const)(
    "a close by %s that waited for its worker, whose last turn %s",
    async (by, status, unfinished) => {
      const gateway = testWorkerGateway(
        db,
        testSessionCatalog({
          models: [TEST_MODEL],
          repositories: {
            "sample-app": {
              url: "https://example.invalid/app.git",
              branch: "main",
              auth: { kind: "github_app", registered: true },
            },
          },
        }),
      );
      const { sessionId, ...worker } = await claimedSession(
        db,
        gateway,
        testCaller(randomUUID()),
      );
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      if (!input) throw new Error("no input delivered");
      expect(await close(sessionId, by)).toBe("closing");
      expect((await shown(sessionId)).unfinished).toBe(false);
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: input.turn_id,
        finalize_key: `${worker.scope.attempt_id}:${input.turn_id}`,
        final_source_sequence: 0,
        terminal: {
          status,
          reason: status === "failed" ? "engine_failed" : null,
          result: null,
          usage: null,
        },
        checkpoint: {
          revision: 0,
          manifest_ref: `manifests/${sessionId}/0`,
          manifest_sha256: randomBytes(32).toString("hex"),
        },
      });
      await confirmExecutionGone(db, worker.executionId);
      expect(await shown(sessionId)).toEqual(closedAs(unfinished));
    },
  );

  test("the workspace is on, then saved, and gone when its keep ends", async () => {
    const workspaceOf = async (sessionId: string) => {
      const { ownerId } = await sessionRow(db, sessionId);
      const session = await createPostgresSessionReader(db).getSession(
        ownerId,
        sessionId,
      );
      return session?.workspace;
    };
    const keep = (sessionId: string, workspaceRetainedUntil: Date | null) =>
      db
        .update(sessions)
        .set({ workspaceRetainedUntil })
        .where(eq(sessions.id, sessionId));
    const inAnHour = () => new Date(Date.now() + 3_600_000);

    const untouched = await newPartitionedSession(db, "1");
    expect(await workspaceOf(untouched.sessionId)).toBeNull();

    const gateway = testWorkerGateway(
      db,
      testSessionCatalog({
        models: [TEST_MODEL],
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
    );
    const { sessionId, ...worker } = await claimedSession(
      db,
      gateway,
      testCaller(randomUUID()),
    );
    expect(await workspaceOf(sessionId)).toBe("on");
    await confirmExecutionGone(db, worker.executionId);
    expect(await workspaceOf(sessionId)).toBe("saved");

    expect(await close(sessionId, undefined)).toBe("closed");
    await keep(sessionId, inAnHour());
    expect(await workspaceOf(sessionId)).toBe("saved");
    await keep(sessionId, new Date(Date.now() - 1_000));
    expect(await workspaceOf(sessionId)).toBe("gone");
    await keep(sessionId, null);
    expect(await workspaceOf(sessionId)).toBe("gone");
    // Its removal began while it still had time left.
    await keep(sessionId, inAnHour());
    await db
      .update(sessions)
      .set({ workspaceReclaimedAt: new Date() })
      .where(eq(sessions.id, sessionId));
    expect(await workspaceOf(sessionId)).toBe("gone");
  });

  test("every write that closes a session goes through closedSession", () => {
    const root = join(import.meta.dir, "..");
    const writes = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter(
        (file) =>
          file.endsWith(".ts") &&
          !file.endsWith(".test.ts") &&
          !file.startsWith("testing/"),
      )
      .flatMap((file) => {
        const source = readFileSync(join(root, file), "utf8");
        return [
          // An outcome names the state it met; it writes none.
          ...source.matchAll(/^(?!.*outcome:).*admissionState: "closed".*$/gm),
          // A state held in a variable: neither of the two moves to closed.
          ...source.matchAll(/^.*\badmissionState: into\b.*$/gm),
          // A column being set has no table before it.
          ...source.matchAll(
            /\bSET\b(?:(?!\bWHERE\b|\bFROM\b)[^`;])*(?<![.\w])admission_state\s*=\s*'closed'/g,
          ),
        ].map(() => file);
      })
      .sort();
    expect(writes).toEqual([
      "sessions/closed-session.ts",
      "sessions/emergency-stop.ts",
      "sessions/source-deletion.ts",
    ]);
  });

  test("whatever closes a session ends what its stop held there", () => {
    const root = join(import.meta.dir, "..");
    const without = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter(
        (file) =>
          file.endsWith(".ts") &&
          !file.endsWith(".test.ts") &&
          !file.startsWith("testing/"),
      )
      .filter((file) => {
        const source = readFileSync(join(root, file), "utf8");
        return (
          /(?<!function )\b(?:closedSession|closeSessionRow)\(/.test(source) &&
          !source.includes("workClosed(tx, ")
        );
      })
      .sort();
    // It closes what is hidden, whose reminders were cancelled as it was.
    expect(without).toEqual(["sessions/purge-again.ts"]);
  });
});
