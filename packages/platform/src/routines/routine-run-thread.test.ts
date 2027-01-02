import { describe, expect, test } from "bun:test";
import {
  type AuthorizationRequest,
  DEFAULT_SURFACE_CEILING,
  formatSurfaceRef,
} from "@werft-ai/contracts";
import type {
  ChannelRoutineRecord,
  RoutineJoinedSession,
} from "./ports/routine-store.ts";
import type { RoutineRunPlace } from "./routine-pass.ts";
import { routineRunThreads } from "./routine-run-thread.ts";

type Deps = Parameters<typeof routineRunThreads>[0];

const THREAD = "1792700000.000900";
const routine = {
  id: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  installationId: crypto.randomUUID(),
  channelId: "C0OPS",
  threadTs: THREAD,
} as ChannelRoutineRecord;
const PLACE: RoutineRunPlace = {
  bindingId: crypto.randomUUID(),
  teamId: "T0ACME",
  channelKind: "private_channel",
  ceiling: DEFAULT_SURFACE_CEILING,
  releaseId: crypto.randomUUID(),
  slackAppId: crypto.randomUUID(),
};
const SESSION = crypto.randomUUID();

/** What each store answers; a thread with a session at rest unless told. */
type World = {
  hidden: "cleanup" | "admin" | null;
  route: Awaited<ReturnType<Deps["threads"]["route"]>>;
  session: Partial<RoutineJoinedSession> | null;
  allowed: boolean;
  stopped: boolean | "by a person";
};

function threadOf(change: Partial<World> = {}) {
  const world: World = {
    hidden: null,
    route: { link: { id: crypto.randomUUID() } as never, sessionId: SESSION },
    session: {},
    allowed: true,
    stopped: false,
    ...change,
  };
  const asked: string[] = [];
  const requests: AuthorizationRequest[] = [];
  const read = routineRunThreads({
    threads: {
      route: async (installationId, surfaceRef) => {
        asked.push(`route ${installationId} ${surfaceRef}`);
        return world.route;
      },
    },
    work: {
      hiddenWork: async (installationId, surfaceRef) => {
        asked.push(`hidden ${installationId} ${surfaceRef}`);
        return world.hidden === "cleanup"
          ? ({ sessionId: SESSION } as never)
          : null;
      },
      hiddenByAdmin: async () =>
        world.hidden === "admin"
          ? { id: "a hiding", inCodeChannel: false }
          : null,
      stoppedWork: async (sessionId) => {
        asked.push(`stopped ${sessionId}`);
        return world.stopped
          ? ({ byPerson: world.stopped === "by a person" } as never)
          : null;
      },
    },
    sessions: {
      joinedSession: async (sessionId) => {
        asked.push(`session ${sessionId}`);
        return (
          world.session && {
            lastTurn: "completed",
            awaitsInput: false,
            providerTokens: 10,
            sourceDeleted: false,
            stoppedOnDeletedSource: false,
            ...world.session,
          }
        );
      },
    },
    authorization: {
      authorize: async (request, options) => {
        asked.push(`allow ${options?.record}`);
        requests.push(request);
        return { outcome: world.allowed ? "allow" : "deny" } as never;
      },
    },
  });
  return { read: () => read(routine, THREAD, PLACE), asked, requests };
}

const REF = formatSurfaceRef("C0OPS", THREAD);

describe("routineRunThreads", () => {
  test("a thread whose session is at rest and that the run reaches: nothing is in the way", async () => {
    const { read, asked, requests } = threadOf();
    expect(await read()).toBeNull();
    expect(asked).toEqual([
      `hidden ${routine.installationId} ${REF}`,
      `route ${routine.installationId} ${REF}`,
      `session ${SESSION}`,
      // Asked without keeping the decision.
      "allow false",
      `stopped ${SESSION}`,
    ]);
    // Asked as the run's own turn is: the routine's install, for its agent
    // in its channel, to add a turn to that session.
    expect(requests).toMatchObject([
      {
        subject: {
          principal: { kind: "installation", id: routine.installationId },
          surface: {
            kind: "slack",
            binding_id: PLACE.bindingId,
            channel_kind: "private_channel",
            agent_id: routine.agentId,
            channel_id: "C0OPS",
            routine_id: routine.id,
          },
        },
        action: "session.submit",
        resource: {
          kind: "session",
          id: SESSION,
          owner_scope: routine.workspaceId,
        },
      },
    ]);
  });

  test("a thread that holds no link, or a link whose session is not made yet, stops nothing and reads no session", async () => {
    for (const route of [
      { link: null, sessionId: null },
      { link: { id: crypto.randomUUID() } as never, sessionId: null },
    ]) {
      const { read, asked } = threadOf({ route });
      expect(await read()).toBeNull();
      expect(asked).toEqual([
        `hidden ${routine.installationId} ${REF}`,
        `route ${routine.installationId} ${REF}`,
      ]);
    }
  });

  const unreachable: [string, Partial<World>][] = [
    ["work the cleanup hides", { hidden: "cleanup" }],
    ["a thread an owner hid", { hidden: "admin" }],
    ["a link that was revoked", { route: "revoked" }],
    ["a session that is gone", { session: null }],
    ["a session the routine's run may not add a turn to", { allowed: false }],
  ];
  test.each(unreachable)(
    "%s: the thread cannot be reached",
    async (_what, change) => {
      expect(await threadOf(change).read()).toBe("place_unreachable");
    },
  );

  const stopped: [string, Partial<World>][] = [
    ["a session stopped or paused", { stopped: true }],
    [
      "a turn that waits on a person",
      {
        session: {
          lastTurn: "needs_input",
          awaitsInput: true,
          providerTokens: 1,
        },
      },
    ],
    [
      "a last turn that was cut off",
      {
        session: {
          lastTurn: "interrupted",
          awaitsInput: false,
          providerTokens: 1,
        },
      },
    ],
    [
      "a last turn whose end is not known",
      {
        session: {
          lastTurn: "outcome_unknown",
          awaitsInput: false,
          providerTokens: 1,
        },
      },
    ],
  ];
  test.each(stopped)(
    "%s: the work in the thread is stopped",
    async (_what, change) => {
      expect(await threadOf(change).read()).toBe("thread_work_stopped");
    },
  );

  test("a person's turn that is running or queued stops nothing: the run's turn waits its place behind it", async () => {
    for (const lastTurn of ["running", "queued"] as const) {
      expect(
        await threadOf({
          session: { lastTurn, awaitsInput: false, providerTokens: 1 },
        }).read(),
      ).toBeNull();
    }
  });

  test("work a person stopped in the thread stops no later run", async () => {
    expect(await threadOf({ stopped: "by a person" }).read()).toBeNull();
  });

  test("a session stopped on a deleted message stops nothing: the run opens another in its thread", async () => {
    const session = {
      lastTurn: "interrupted",
      awaitsInput: false,
      sourceDeleted: true,
      providerTokens: 1,
    } as const;
    expect(await threadOf({ session, stopped: true }).read()).toBeNull();
    expect(await threadOf({ session, allowed: false }).read()).toBe(
      "place_unreachable",
    );
  });

  test("a thread that cannot be reached is told before work that is stopped, and a session the run does not reach is not read for its work", async () => {
    const { read, asked } = threadOf({ allowed: false, stopped: true });
    expect(await read()).toBe("place_unreachable");
    expect(asked.some((line) => line.startsWith("stopped"))).toBe(false);
    expect(await threadOf({ hidden: "cleanup", stopped: true }).read()).toBe(
      "place_unreachable",
    );
  });
});
