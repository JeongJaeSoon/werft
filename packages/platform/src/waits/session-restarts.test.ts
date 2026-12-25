import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type SessionId,
  scopesForRole,
  type WaitId,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/policy.ts";
import { SessionServiceError } from "../access-control/service-errors.ts";
import type {
  RearmOutcome,
  SessionRestart,
  SessionRestartStore,
} from "./ports/session-restart-store.ts";
import { createSessionRestartService } from "./session-restarts.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID() as SessionId;
const WRITER = crypto.randomUUID();
const READER = crypto.randomUUID();
const ITEM = { type: "wait", id: crypto.randomUUID() } as const;

const person = (id: string) =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const authorization: AuthorizationPolicy = {
  authorize: async ({ action, subject }: AuthorizationRequest) => {
    const id = subject.principal?.id;
    const allowed =
      id === WRITER || (id === READER && action === "session.read");
    return {
      outcome: allowed ? "allow" : "deny",
      reason_code: "role",
      effective_scopes: [],
    } as unknown as AuthorizationDecision;
  },
};

function service(store: Partial<SessionRestartStore>) {
  const pressed: unknown[] = [];
  const restarts = createSessionRestartService({
    authorization,
    restarts: {
      list: async () => [],
      rearm: async (input) => {
        pressed.push(input);
        return { outcome: "not_found" };
      },
      ...store,
    },
  });
  return { restarts, pressed };
}

const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "ok",
    (error) => (error instanceof SessionServiceError ? error.code : error),
  );

describe("a session's restarts", () => {
  test("whoever reads the session sees them, and no one else", async () => {
    const at = new Date(Date.UTC(2026, 11, 14));
    const restart: SessionRestart = {
      at,
      by: null,
      throughTurn: 0,
      stoppedTurn: false,
      requestsCancelled: 0,
      items: [{ type: "follow_up", id: ITEM.id, until: at, block: "past" }],
    };
    const { restarts } = service({ list: async () => [restart] });
    const read = await restarts.list(person(READER), SESSION);
    expect(read).toMatchObject({
      can_rearm: false,
      items: [
        {
          through_turn_id: null,
          items: [
            { type: "follow_up", block: "past", until: at.toISOString() },
          ],
        },
      ],
    });
    expect((await restarts.list(person(WRITER), SESSION)).can_rearm).toBe(true);
    const stranger = person(crypto.randomUUID());
    expect(await codeOf(restarts.list(stranger, SESSION))).not.toBe("ok");
  });

  test("arming again is for a signed-in person who may write in the session", async () => {
    const { restarts, pressed } = service({});
    for (const caller of [
      person(READER),
      person(crypto.randomUUID()),
      testCaller(WORKSPACE),
    ]) {
      expect(await codeOf(restarts.rearm(caller, SESSION, ITEM))).toBe(
        "FORBIDDEN",
      );
    }
    expect(pressed).toEqual([]);
    await codeOf(restarts.rearm(person(WRITER), SESSION, ITEM));
    expect(pressed).toMatchObject([{ sessionId: SESSION, ...ITEM }]);
  });

  test("a press that armed answers its receipt, and one that did not the reason", async () => {
    const press = (outcome: (receiptId: string) => RearmOutcome) =>
      service({
        rearm: async ({ receiptId }) => outcome(receiptId),
      }).restarts.rearm(person(WRITER), SESSION, ITEM);
    const armed = await press((receiptId) => ({
      outcome: "armed",
      id: crypto.randomUUID() as WaitId,
      receiptId,
    }));
    expect(armed.block).toBeNull();
    expect(armed.receipt_id).not.toBeNull();
    expect(
      await press(() => ({ outcome: "blocked", block: "rearmed" })),
    ).toEqual({ block: "rearmed", receipt_id: null });
    expect(await codeOf(press(() => ({ outcome: "closed" })))).toBe(
      "SESSION_CLOSED",
    );
    expect(await codeOf(press(() => ({ outcome: "actor_inactive" })))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(press(() => ({ outcome: "not_found" })))).toBe(
      "NOT_FOUND",
    );
  });
});
