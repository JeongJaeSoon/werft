import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { SessionServiceError } from "../access-control/service-errors.ts";
import { createSessionService } from "./session-service.ts";
import { createTaskClose } from "./task-close.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const STARTER = crypto.randomUUID();

const onWeb = (id: string) =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    "r",
  );

/** The real policy over a session STARTER started and everyone only views. */
function stopsOf() {
  const reached: string[] = [];
  const store = (name: string) => async () => {
    reached.push(name);
    return { outcome: "accepted", response: {} };
  };
  const authorization = createAuthorizationPolicy({
    agents: { agentOf: async () => null, relationTo: async () => null },
    sessions: {
      visibleTo: async () => true,
      originOf: async () => ({ creatorUserId: STARTER, creatorApiKeyId: null }),
      cleanedUp: async () => null,
      privateChannels: async () => [],
      hiddenByAdmin: async () => false,
      shareAccess: async () => "view",
    },
  });
  const sessions = createSessionService({
    authorization,
    controls: {
      terminateAtomic: store("terminate"),
      pauseAtomic: store("pause"),
      closeAtomic: store("close"),
    },
  } as never);
  const tasks = createTaskClose({
    authorization,
    closes: {
      close: async () => {
        reached.push("task");
        return "closed";
      },
    },
  });
  const asked = { idempotencyKey: "k", body: { expected_revision: 1 } };
  return {
    reached,
    stops: {
      terminate: (caller: Caller) =>
        sessions.terminateSession(caller, SESSION, asked),
      pause: (caller: Caller) => sessions.pauseSession(caller, SESSION, asked),
      close: (caller: Caller) => sessions.closeSession(caller, SESSION, asked),
      task: (caller: Caller) => tasks.close(caller, SESSION, "completed"),
    },
  };
}

describe("a session its starter may only view", () => {
  test.each(["terminate", "pause", "close", "task"] as const)(
    "%s is theirs to ask all the same, and nobody else's",
    async (way) => {
      const { reached, stops } = stopsOf();
      await stops[way](onWeb(STARTER));
      expect(reached).toEqual([way]);
      const refused = await stops[way](onWeb(crypto.randomUUID())).catch(
        (error: unknown) => error,
      );
      if (way === "task") {
        expect(refused).toBe("not_permitted");
      } else {
        expect(refused).toBeInstanceOf(SessionServiceError);
        expect(refused).toMatchObject({
          code: "FORBIDDEN",
          details: { reason_code: "share_view_only" },
        });
      }
      expect(reached).toEqual([way]);
    },
  );
});
