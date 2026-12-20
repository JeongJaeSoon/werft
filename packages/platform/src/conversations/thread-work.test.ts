import { describe, expect, test } from "bun:test";
import { type Caller, SessionServiceError } from "../access-control/index.ts";
import type { SessionLinkRecord } from "../surface/ports/session-link-store.ts";
import type { ThreadOpening, ThreadRoute } from "./thread-sessions.ts";
import {
  continueThreadWork,
  threadWorkChoice,
  threadWorkTarget,
} from "./thread-work.ts";

const OWN_TS = "1.1";
const OTHER_TS = "1.2";

const linkOf = (
  openedByTs: string,
  sessionId: string | null,
): SessionLinkRecord =>
  ({ id: crypto.randomUUID(), openedByTs, sessionId }) as SessionLinkRecord;

describe("threadWorkChoice", () => {
  test("the work's own link opens a new task, a session there or not", () => {
    expect(threadWorkChoice(linkOf(OWN_TS, null), null, OWN_TS)).toEqual({
      kind: "spawn",
    });
    const held = crypto.randomUUID();
    expect(threadWorkChoice(linkOf(OWN_TS, held), held, OWN_TS)).toEqual({
      kind: "spawn",
    });
  });

  test("another's link hands the work to the session the link holds", () => {
    const held = crypto.randomUUID();
    expect(threadWorkChoice(linkOf(OTHER_TS, held), null, OWN_TS)).toEqual({
      kind: "route",
      sessionId: held,
    });
  });

  test("another's link with the session it made but never learned", () => {
    const made = crypto.randomUUID();
    expect(threadWorkChoice(linkOf(OTHER_TS, null), made, OWN_TS)).toEqual({
      kind: "route",
      sessionId: made,
    });
  });

  test("another's link with no session yet is waited for", () => {
    expect(threadWorkChoice(linkOf(OTHER_TS, null), null, OWN_TS)).toBe("wait");
  });
});

describe("threadWorkTarget", () => {
  const target = (route: ThreadRoute, reserved = linkOf(OWN_TS, null)) => {
    const reserves: number[] = [];
    const found = threadWorkTarget(
      { route: async () => route },
      {
        installationId: crypto.randomUUID(),
        surfaceRef: "C1:1.0",
        openerTs: OWN_TS,
        reserveOwnLink: async () => {
          reserves.push(1);
          return reserved;
        },
      },
    );
    return { found, reserves };
  };

  test("a revoked thread takes no work and reserves nothing", async () => {
    const { found, reserves } = target("revoked");
    expect(await found).toBe("revoked");
    expect(reserves).toEqual([]);
  });

  test("a thread with no open link is reserved for the work's new task", async () => {
    const reserved = linkOf(OWN_TS, null);
    const { found, reserves } = target(
      { link: null, sessionId: null },
      reserved,
    );
    expect(await found).toEqual({
      kind: "spawn",
      link: reserved,
      sessionId: null,
    });
    expect(reserves).toEqual([1]);
  });

  test("the work's own link keeps the session it already opened", async () => {
    const own = linkOf(OWN_TS, null);
    const made = crypto.randomUUID();
    const { found, reserves } = target({ link: own, sessionId: made });
    expect(await found).toEqual({ kind: "spawn", link: own, sessionId: made });
    expect(reserves).toEqual([]);
  });

  test("another's open session takes the work", async () => {
    const held = crypto.randomUUID();
    const { found } = target({ link: linkOf(OTHER_TS, held), sessionId: held });
    expect(await found).toEqual({ kind: "route", sessionId: held });
  });

  test("another's link still opening is waited for", async () => {
    const { found } = target({
      link: linkOf(OTHER_TS, null),
      sessionId: null,
    });
    expect(await found).toBe("wait");
  });
});

describe("continueThreadWork", () => {
  const caller = { requestId: crypto.randomUUID() } as unknown as Caller;
  const opening: ThreadOpening = {
    message: "run",
    shareScope: undefined,
    parent: null,
  };

  const world = (fail?: SessionServiceError | Error) => {
    const appended: { sessionId: string; key: string; message: string }[] = [];
    const opened: { linkId: string; opening: ThreadOpening }[] = [];
    const dropped: string[] = [];
    const made = crypto.randomUUID();
    const deps = {
      threads: {
        append: async (
          _caller: Caller,
          sessionId: string,
          input: { idempotencyKey: string; body: { message: string } },
        ) => {
          if (fail) throw fail;
          appended.push({
            sessionId,
            key: input.idempotencyKey,
            message: input.body.message,
          });
          return { turn_id: "7" };
        },
        open: async (
          _caller: Caller,
          link: SessionLinkRecord,
          given: ThreadOpening,
        ) => {
          if (fail) throw fail;
          opened.push({ linkId: link.id, opening: given });
          return made;
        },
      },
      dropUnopenedLink: async (link: SessionLinkRecord) => {
        dropped.push(link.id);
      },
    } as unknown as Parameters<typeof continueThreadWork>[0];
    return { deps, appended, opened, dropped, made };
  };
  const input = (key: string) => ({
    idempotencyKey: key,
    message: async () => "run",
    opening: async () => opening,
  });

  test("an open session gets the work as one queued turn, keyed", async () => {
    const w = world();
    const sessionId = crypto.randomUUID();
    const key = crypto.randomUUID();
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "route", sessionId },
        input(key),
      ),
    ).toEqual({ kind: "routed", sessionId, turnId: "7" });
    expect(w.appended).toEqual([{ sessionId, key, message: "run" }]);
    expect(w.opened).toEqual([]);
  });

  test("a new task opens on the work's own link", async () => {
    const w = world();
    const link = linkOf(OWN_TS, null);
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "spawn", link, sessionId: null },
        input(crypto.randomUUID()),
      ),
    ).toEqual({ kind: "opened", sessionId: w.made });
    expect(w.opened).toEqual([{ linkId: link.id, opening }]);
  });

  test("a link that already holds its session opens no second", async () => {
    const w = world();
    const held = crypto.randomUUID();
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "spawn", link: linkOf(OWN_TS, null), sessionId: held },
        input(crypto.randomUUID()),
      ),
    ).toEqual({ kind: "opened", sessionId: held });
    expect(w.opened).toEqual([]);
  });

  test("a refusal waiting may clear is tried again, the link kept", async () => {
    for (const kind of ["route", "spawn"] as const) {
      const w = world(new SessionServiceError("BACKEND_UNAVAILABLE", "down"));
      const target =
        kind === "route"
          ? { kind, sessionId: crypto.randomUUID() }
          : { kind, link: linkOf(OWN_TS, null), sessionId: null };
      expect(
        await continueThreadWork(
          w.deps,
          caller,
          target,
          input(crypto.randomUUID()),
        ),
      ).toEqual({ kind: "retry" });
      expect(w.dropped).toEqual([]);
    }
  });

  test("another's message opening the link first is tried again", async () => {
    const w = world(new SessionServiceError("IDEMPOTENCY_CONFLICT", "taken"));
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "spawn", link: linkOf(OWN_TS, null), sessionId: null },
        input(crypto.randomUUID()),
      ),
    ).toEqual({ kind: "retry" });
    expect(w.dropped).toEqual([]);
  });

  test("the same conflict on an open session's turn is a refusal", async () => {
    const w = world(new SessionServiceError("IDEMPOTENCY_CONFLICT", "taken"));
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "route", sessionId: crypto.randomUUID() },
        input(crypto.randomUUID()),
      ),
    ).toEqual({ kind: "refused", code: "IDEMPOTENCY_CONFLICT" });
  });

  test("a refused new task gives back the link it reserved", async () => {
    const w = world(new SessionServiceError("BUDGET_EXCEEDED", "spent"));
    const link = linkOf(OWN_TS, null);
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "spawn", link, sessionId: null },
        input(crypto.randomUUID()),
      ),
    ).toEqual({ kind: "refused", code: "BUDGET_EXCEEDED" });
    expect(w.dropped).toEqual([link.id]);
  });

  test("a refused turn of another's session leaves that link alone", async () => {
    const w = world(new SessionServiceError("FORBIDDEN", "no"));
    expect(
      await continueThreadWork(
        w.deps,
        caller,
        { kind: "route", sessionId: crypto.randomUUID() },
        input(crypto.randomUUID()),
      ),
    ).toEqual({ kind: "refused", code: "FORBIDDEN" });
    expect(w.dropped).toEqual([]);
  });

  test("an error that is not a session refusal is thrown", async () => {
    const w = world(new Error("boom"));
    await expect(
      continueThreadWork(
        w.deps,
        caller,
        { kind: "spawn", link: linkOf(OWN_TS, null), sessionId: null },
        input(crypto.randomUUID()),
      ),
    ).rejects.toThrow("boom");
    expect(w.dropped).toEqual([]);
  });
});
