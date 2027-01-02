import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ExecutionBackend,
  type RemovalDeadline,
  reclaimWorkspaces,
  type WorkspaceRemovalResult,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresSessionControl,
} from "../index.ts";
import * as schema from "../schema.ts";
import { sessions, turns, unassignedSessions } from "../schema.ts";
import { endWorkspaceRetention } from "../sessions/purge-again.ts";
import { workspaceStanding } from "../sessions/session-standings.ts";
import { planLaunchFor } from "../testing/launches.ts";
import { fixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const KEPT_MS = 14 * DAY_MS;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
let provider: Provider;

/**
 * A provider that keeps a session's workspace under one name for good, as
 * Kubernetes does: what is read under it may be a later one than was asked for.
 */
class Provider {
  readonly workspaces = new Map<string, { made: number; sessionId: string }>();
  readonly asked: Array<"read" | "remove"> = [];
  /** Runs between the read being sent and its answer. */
  reading: () => Promise<void> = async () => {};
  /** What the removal does instead of succeeding. */
  removing: (id: string) => WorkspaceRemovalResult | undefined = () =>
    undefined;

  make(sessionId: string): string {
    const id = `werft-ws-${sessionId}`;
    this.workspaces.set(id, { made: this.workspaces.size + 1, sessionId });
    return id;
  }

  async remove(
    id: string,
    deadline: RemovalDeadline,
  ): Promise<WorkspaceRemovalResult> {
    deadline.throwIfAborted();
    this.asked.push("read");
    await this.reading();
    if (!this.workspaces.has(id)) return { outcome: "absent" };
    deadline.throwIfAborted();
    this.asked.push("remove");
    const instead = this.removing(id);
    if (instead !== undefined) return instead;
    this.workspaces.delete(id);
    return { outcome: "removed" };
  }
}

const unused = () => {
  throw new Error("not part of workspace reclaim");
};

function backend(): ExecutionBackend {
  return {
    capabilities: () => ({ suspend: false }),
    ensureExecution: unused,
    inspect: unused,
    kind: "kubernetes",
    listManaged: unused,
    listWorkspaces: async () =>
      [...provider.workspaces].map(([id, { sessionId }]) => ({
        ageFixed: true,
        createdAt: new Date(0),
        id,
        sessionId,
      })),
    removeWorkspace: (id, _owner, deadline) => {
      if (deadline === undefined) throw new Error("asked with no deadline");
      return provider.remove(id, deadline);
    },
    resolveImage: unused,
    terminate: unused,
  };
}

type Store = typeof store;

async function pass(overrides: Partial<Store> = {}) {
  const warned: string[] = [];
  const summary = await reclaimWorkspaces({
    backend: backend(),
    logger: {
      error() {},
      info() {},
      warn: (message) => void warned.push(message),
    },
    store: { ...store, ...overrides },
    workspaceTtls: { pausedTtlMs: DAY_MS, stoppedTtlMs: DAY_MS },
  });
  return { ...summary, warned };
}

/** Stopped past its TTL, with a checkpoint to resume from. */
async function stoppedSession() {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    ...sessionPinColumns(),
    admissionState: "stopped",
    agentReleaseId: await fixtureRelease(db),
    branch: `session/${id}`,
    checkpointRevision: 2,
    id,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/repo.git",
    status: "stopped",
    updatedAt: new Date(Date.now() - DAY_MS - MINUTE_MS),
  });
  await db.insert(unassignedSessions).values({ sessionId: id });
  await planLaunchFor(db, id);
  return { id, workspace: provider.make(id) };
}

type Session = Awaited<ReturnType<typeof stoppedSession>>;

/** The same over a turn no checkpoint holds: a close keeps its files. */
async function unsavedSession(): Promise<Session> {
  const session = await stoppedSession();
  await db.insert(turns).values({
    deliveryStartedAt: new Date(),
    endedAt: new Date(),
    message: "changes some files",
    sequence: 1,
    sessionId: session.id,
    startedAt: new Date(),
    status: "completed",
  });
  return session;
}

async function rowOf({ id }: Session) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (row === undefined) throw new Error(`no session ${id}`);
  return row;
}

const asking = async (session: Session) => ({
  expectedRevision: (await rowOf(session)).revision,
  idempotencyKey: crypto.randomUUID(),
  now: new Date(),
  payloadHash: crypto.randomUUID(),
  principal: { ownerId: "owner-a" },
  sessionId: session.id,
});

async function close(session: Session): Promise<void> {
  const closed = await createPostgresSessionControl(db).terminateAtomic({
    ...(await asking(session)),
    reason: null,
  });
  expect(closed.outcome).toBe("accepted");
}

async function resume(session: Session): Promise<string> {
  const resumed = await createPostgresSessionControl(db).resumeAtomic(
    await asking(session),
  );
  return resumed.outcome;
}

/** Closed with its files kept: still there, and for fourteen days from the close. */
async function expectKept(session: Session): Promise<void> {
  expect(provider.workspaces.has(session.workspace)).toBe(true);
  const { admissionState, workspaceRetainedUntil } = await rowOf(session);
  expect(admissionState).toBe("closed");
  const left = (workspaceRetainedUntil?.getTime() ?? 0) - Date.now();
  expect(left).toBeGreaterThan(KEPT_MS - MINUTE_MS);
}

const standingOf = async (session: Session) =>
  workspaceStanding(await rowOf(session), true, new Date().toISOString());

/** Moves this process's clock and, with it, the in-process database's. */
function later(ms: number): void {
  setSystemTime(new Date(Date.now() + ms));
}

function gate() {
  const { promise: opened, resolve: open } = Promise.withResolvers<void>();
  const { promise: reached, resolve: arrive } = Promise.withResolvers<void>();
  return {
    open,
    reached,
    async stand() {
      arrive();
      await opened;
    },
  };
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  provider = new Provider();
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async (text: string) => ({
        rows: (await client.query<Record<string, unknown>>(text)).rows,
      }),
      release: () => undefined,
      on: () => undefined,
      off: () => undefined,
    }),
  });
});

afterEach(async () => {
  setSystemTime();
  await client.close();
});

const failing = () => {
  throw new Error("the provider did not answer");
};

describe("a workspace's removal against a close", () => {
  test("a close before the first leave keeps the workspace", async () => {
    const session = await unsavedSession();

    const summary = await pass({
      async filterRetainedSessions(ids, ttls) {
        const retained = await store.filterRetainedSessions(ids, ttls);
        expect(retained).toEqual([]);
        await close(session);
        return retained;
      },
    });

    expect(provider.asked).toEqual([]);
    expect(summary.workspacesReclaimed).toEqual([]);
    await expectKept(session);
  });

  test("a close after a failed attempt keeps the workspace, and the next pass asks the provider nothing", async () => {
    const session = await unsavedSession();
    provider.removing = failing;
    expect((await pass()).workspacesFailed).toEqual([session.workspace]);
    await close(session);
    provider.asked.length = 0;

    await pass();

    expect(provider.asked).toEqual([]);
    await expectKept(session);
  });

  test("a close between a retry's listing and its leave keeps the workspace, and the provider is asked nothing", async () => {
    const session = await unsavedSession();
    provider.removing = failing;
    await pass();
    provider.asked.length = 0;
    provider.removing = () => undefined;

    await pass({
      async listPendingWorkspaceReclaims() {
        const pending = await store.listPendingWorkspaceReclaims();
        expect(pending).toHaveLength(1);
        await close(session);
        return pending;
      },
    });

    expect(provider.asked).toEqual([]);
    await expectKept(session);
  });

  test("a close after the leave promises nothing: the removal goes on and the session reads as gone", async () => {
    const session = await unsavedSession();
    const removal = gate();
    provider.reading = removal.stand;
    const running = pass();
    await removal.reached;
    await close(session);
    removal.open();

    expect((await running).workspacesReclaimed).toEqual([session.workspace]);
    expect(provider.workspaces.size).toBe(0);
    expect((await rowOf(session)).admissionState).toBe("closed");
    expect(await standingOf(session)).toEqual({
      workspace: "gone",
      workspace_retained_until: null,
    });
  });

  test("when that removal fails, what is left is not touched again until the close's keep is over", async () => {
    const session = await unsavedSession();
    const removal = gate();
    provider.reading = removal.stand;
    provider.removing = failing;
    const running = pass();
    await removal.reached;
    await close(session);
    removal.open();
    expect((await running).workspacesFailed).toEqual([session.workspace]);
    provider.asked.length = 0;
    provider.removing = () => undefined;

    await pass();
    expect(provider.asked).toEqual([]);
    await expectKept(session);

    later(KEPT_MS + MINUTE_MS);
    expect((await pass()).workspacesReclaimed).toEqual([session.workspace]);
  });
});

describe("a workspace's removal against a resume", () => {
  test("a resume before the first leave keeps the workspace", async () => {
    const session = await stoppedSession();

    await pass({
      async filterRetainedSessions(ids, ttls) {
        const retained = await store.filterRetainedSessions(ids, ttls);
        expect(await resume(session)).toBe("accepted");
        return retained;
      },
    });

    expect(provider.asked).toEqual([]);
    expect(provider.workspaces.has(session.workspace)).toBe(true);
    expect((await rowOf(session)).admissionState).toBe("active");
  });

  test("a resume after the leave is refused until the removal settles", async () => {
    const session = await stoppedSession();
    const removal = gate();
    provider.reading = removal.stand;
    const running = pass();
    await removal.reached;
    expect(await resume(session)).toBe("workspace_reclaiming");
    removal.open();
    await running;

    expect(provider.workspaces.size).toBe(0);
    expect(await resume(session)).toBe("accepted");
    expect((await rowOf(session)).workspaceStamp).toBeNull();
  });

  test("a removal whose answer was lost refuses a resume until the next pass finds the workspace absent", async () => {
    const session = await stoppedSession();
    provider.removing = (id) => {
      provider.workspaces.delete(id);
      return failing();
    };
    await pass();
    expect(await resume(session)).toBe("workspace_reclaiming");

    expect((await pass()).workspacesReclaimed).toEqual([session.workspace]);
    expect(await resume(session)).toBe("accepted");
  });

  test("a workspace once being removed is not given back: in use at a retry, it keeps the claim, warns every pass and refuses the resume", async () => {
    const session = await stoppedSession();
    provider.removing = failing;
    await pass();
    provider.removing = () => ({ outcome: "in_use" });

    for (const _ of [1, 2]) {
      const again = await pass();
      expect(again.workspacesUnresolved).toEqual([session.workspace]);
      expect(again.warned).toEqual(["Workspace was not reclaimed"]);
      expect(await resume(session)).toBe("workspace_reclaiming");
    }

    provider.removing = () => undefined;
    await pass();
    expect(await resume(session)).toBe("accepted");
  });

  test("in use at the first attempt, it is given back at once", async () => {
    const session = await stoppedSession();
    provider.removing = () => ({ outcome: "in_use" });
    await pass();
    expect(await resume(session)).toBe("accepted");
  });
});

describe("an attempt that stands still", () => {
  /** A pass whose attempt got its leave and then no further. */
  async function stalled() {
    const session = await stoppedSession();
    const removal = gate();
    provider.reading = removal.stand;
    const running = pass();
    await removal.reached;
    provider.reading = async () => {};
    provider.asked.length = 0;
    return { removal, running, session };
  }

  test("within five minutes no other pass gets leave", async () => {
    const { removal, running, session } = await stalled();
    later(5 * MINUTE_MS - 5_000);

    await pass();

    expect(provider.asked).toEqual([]);
    expect(provider.workspaces.has(session.workspace)).toBe(true);
    removal.open();
    await running;
  });

  test("waking after another pass removed the workspace and a resume made a new one, it sends no removal and settles nothing", async () => {
    const { removal, running, session } = await stalled();
    later(5 * MINUTE_MS + 5_000);
    expect((await pass()).workspacesReclaimed).toEqual([session.workspace]);
    expect(await resume(session)).toBe("accepted");
    provider.make(session.id);
    provider.asked.length = 0;
    const before = await rowOf(session);

    removal.open();

    expect((await running).workspacesFailed).toEqual([session.workspace]);
    expect(provider.asked).toEqual([]);
    expect(provider.workspaces.has(session.workspace)).toBe(true);
    expect(await rowOf(session)).toEqual(before);
  });

  test.each([
    [
      "settled it and a resume made a new workspace",
      async (session: Session) => {
        expect((await pass()).workspacesReclaimed).toEqual([session.workspace]);
        expect(await resume(session)).toBe("accepted");
        provider.make(session.id);
      },
    ],
    [
      "tried it under another claim id",
      async (session: Session) => {
        const { workspaceReclaimId } = await rowOf(session);
        provider.removing = failing;
        expect((await pass()).workspacesFailed).toEqual([session.workspace]);
        provider.removing = () => undefined;
        expect((await rowOf(session)).workspaceReclaimId).not.toBe(
          workspaceReclaimId,
        );
      },
    ],
  ])(
    "a pass that listed a claim before another pass %s gets no leave, asks the provider nothing and writes nothing",
    async (_what, meanwhile) => {
      const session = await stoppedSession();
      provider.removing = failing;
      await pass();
      provider.removing = () => undefined;
      let before: Awaited<ReturnType<typeof rowOf>> | undefined;

      await pass({
        async listPendingWorkspaceReclaims() {
          const pending = await store.listPendingWorkspaceReclaims();
          expect(pending).toHaveLength(1);
          await meanwhile(session);
          provider.asked.length = 0;
          before = await rowOf(session);
          return pending;
        },
      });

      expect(provider.asked).toEqual([]);
      expect(provider.workspaces.has(session.workspace)).toBe(true);
      expect(before).toBeDefined();
      expect(await rowOf(session)).toEqual(
        before as NonNullable<typeof before>,
      );
    },
  );

  test("its late answer settles nothing of the attempt that came after", async () => {
    const session = await stoppedSession();
    const settling = gate();
    const late = pass({
      async finishWorkspaceReclaim(input) {
        await settling.stand();
        await store.finishWorkspaceReclaim(input);
      },
    });
    await settling.reached;
    later(5 * MINUTE_MS + 5_000);
    const second = gate();
    provider.reading = second.stand;
    const running = pass();
    await second.reached;
    const before = await rowOf(session);

    settling.open();
    await late;

    expect(await rowOf(session)).toEqual(before);
    expect(before.workspaceReclaimId).not.toBeNull();
    second.open();
    expect((await running).workspacesReclaimed).toEqual([session.workspace]);
  });
});

describe("a closed session's workspace once nothing keeps it", () => {
  test("goes at the first pass after the keep is over", async () => {
    const session = await unsavedSession();
    await close(session);
    await pass();
    await expectKept(session);

    later(KEPT_MS + MINUTE_MS);

    expect((await pass()).workspacesReclaimed).toEqual([session.workspace]);
    expect(provider.workspaces.size).toBe(0);
  });

  test("goes at the next pass once a deletion ends the keep", async () => {
    const session = await unsavedSession();
    await close(session);
    await endWorkspaceRetention(db, session.id);

    expect((await pass()).workspacesReclaimed).toEqual([session.workspace]);
    expect(provider.workspaces.size).toBe(0);
  });
});
