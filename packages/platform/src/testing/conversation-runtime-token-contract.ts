import { beforeEach, describe, expect, test } from "bun:test";
import {
  CONVERSATION_RUNTIME_STALE_MS,
  CONVERSATION_TURN_LEASE_MS,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { liveRuntimes } from "../conversations/conversation-runtime-liveness.ts";
import type {
  ConversationRuntimeTokenRecord,
  ConversationRuntimeTokenStore,
} from "../conversations/ports/runtime-token-store.ts";
import type {
  ConversationTurnQueue,
  QueuedConversationTurn,
} from "../ports/conversation-turn-queue.ts";
import { hashToken } from "../token-hash.ts";

/** The runtime tokens with the queue whose turns are leased under them. */
export type ConversationRuntimeTokenSubject = {
  tokens: ConversationRuntimeTokenStore;
  queue: ConversationTurnQueue;
  /** A new turn of a topic of its own. */
  turn(): Promise<QueuedConversationTurn>;
};

const START = new Date("2026-12-16T09:00:00.000Z");
const at = (seconds: number) => new Date(START.getTime() + seconds * 1_000);
const bearer = () => ["runtime", "bearer", crypto.randomUUID()].join("-");

/**
 * What enrolling, leaving and revoking do to a seat's tokens and to the
 * turns leased under them, whichever store and queue hold them: the ones in
 * memory and the ones in the database answer each of these the same.
 */
export function conversationRuntimeTokenContract(
  name: string,
  create: () => Promise<ConversationRuntimeTokenSubject>,
): void {
  describe(`conversation runtime tokens: ${name}`, () => {
    let subject: ConversationRuntimeTokenSubject;
    beforeEach(async () => {
      subject = await create();
    });

    async function enroll(
      seat: string,
      via: { kind: "kubernetes"; podUid: string } | { kind: "socket" } = {
        kind: "socket",
      },
      now = at(0),
    ) {
      const text = bearer();
      const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
      const enrolled = await subject.tokens.enroll({
        tokenHash: hashToken(text),
        seat,
        runtimeId,
        via,
        now,
      });
      if (enrolled.outcome !== "enrolled") {
        throw new Error(`${seat} was not enrolled: ${enrolled.outcome}`);
      }
      return { ...enrolled, text, runtimeId };
    }

    const callerOf = (token: ConversationRuntimeTokenRecord) => ({
      id: token.id,
      seat: token.seat,
      origin: token.origin,
    });

    async function queueTurn(now = at(1)) {
      const turn = await subject.turn();
      expect(
        await subject.queue.enqueue(turn, {
          inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
          attempt: 1,
          priorityClass: "called",
          requester: { kind: "user", id: "U0TOKEN" },
          takeBy: new Date(now.getTime() + 30_000),
          now,
        }),
      ).toBe("queued");
      return turn;
    }

    /** Queues a turn and leases it under `holder`'s token. */
    async function hold(
      holder: { token: ConversationRuntimeTokenRecord; runtimeId: string },
      now = at(1),
    ) {
      await queueTurn(now);
      const turn = await subject.queue.lease({
        runtimeId: conversationRuntimeIdSchema.parse(holder.runtimeId),
        now,
        leaseMs: CONVERSATION_TURN_LEASE_MS,
        token: callerOf(holder.token),
      });
      if (turn === null) throw new Error("no turn was leased");
      return turn.turn_id;
    }

    const expired = { outcome: "failed", reason: "lease_expired" };
    const outcome = (turnId: Parameters<ConversationTurnQueue["outcome"]>[0]) =>
      subject.queue.outcome(turnId, at(2));

    const pod = () =>
      ({ kind: "kubernetes", podUid: crypto.randomUUID() }) as const;

    test("forgetting the silent removes only Kubernetes enrolments that asked for nothing since, held no turn and were not taken back by a person", async () => {
      const gone = await enroll("gone", pod());
      const left = await enroll("left", pod());
      await subject.tokens.revoke({
        id: left.token.id,
        reason: "left",
        now: at(1),
      });
      // Asked at the cutoff itself: not yet a whole period ago.
      const onTime = await enroll("on-time", pod());
      await subject.tokens.used({ id: onTime.token.id, now: at(10) });
      const compose = await enroll("compose");
      const cut = await enroll("cut", pod());
      await subject.tokens.revoke({
        id: cut.token.id,
        reason: "operator",
        now: at(1),
      });
      const copied = await enroll("copied", pod());
      await subject.tokens.revoke({
        id: copied.token.id,
        reason: "misuse",
        now: at(1),
      });
      const busy = await enroll("busy", pod());
      await hold(busy);

      const removed = await subject.tokens.forgetSilent(at(10));

      expect(removed.map((token) => token.seat).sort()).toEqual([
        "gone",
        "left",
      ]);
      expect(
        (await subject.tokens.list()).map((token) => token.seat).sort(),
      ).toEqual(["busy", "compose", "copied", "cut", "on-time"]);
      // Its registration is over, and the runtime may enrol anew.
      expect(await subject.tokens.byHash(hashToken(gone.text))).toBeNull();
      expect((await enroll("gone", pod(), at(11))).token.seat).toBe("gone");
      expect(
        await subject.tokens.byHash(hashToken(compose.text)),
      ).not.toBeNull();
    });

    test("a seat that enrols again takes back its own token and ends the turns it held, no other seat's", async () => {
      const first = await enroll("runtime-a");
      const other = await enroll("runtime-b");
      const held = [await hold(first), await hold(first)];
      const kept = await hold(other);

      const again = await enroll("runtime-a", { kind: "socket" }, at(2));

      expect(again.replaced.map((gone) => gone.token.id)).toEqual([
        first.token.id,
      ]);
      expect(again.replaced[0]?.token).toMatchObject({
        revokeReason: "reenrolled",
        seat: "runtime-a",
      });
      expect([...(again.replaced[0]?.endedTurnIds ?? [])].sort()).toEqual(
        [...held].sort(),
      );
      for (const turnId of held) {
        expect(await outcome(turnId)).toMatchObject(expired);
      }
      expect(await outcome(kept)).toBe("pending");
      expect(await subject.tokens.byHash(hashToken(first.text))).toBeNull();
      expect(await subject.tokens.byHash(hashToken(other.text))).toMatchObject({
        id: other.token.id,
      });
      expect(await subject.tokens.byHash(hashToken(again.text))).toEqual({
        id: again.token.id,
        seat: "runtime-a",
        origin: "enrolled",
        runtimeId: again.runtimeId,
      });
    }, 60_000);

    test("revoking a token ends the turns it holds and no other token's, once", async () => {
      const first = await enroll("runtime-a");
      const other = await enroll("runtime-b");
      const held = [await hold(first), await hold(first)];
      const kept = await hold(other);

      const revoked = await subject.tokens.revoke({
        id: first.token.id,
        reason: "left",
        now: at(2),
      });

      expect(revoked?.token).toMatchObject({
        id: first.token.id,
        revokeReason: "left",
      });
      expect(revoked?.token.revokedAt?.toISOString()).toBe(at(2).toISOString());
      expect([...(revoked?.endedTurnIds ?? [])].sort()).toEqual(
        [...held].sort(),
      );
      for (const turnId of held) {
        expect(await outcome(turnId)).toMatchObject(expired);
      }
      expect(await outcome(kept)).toBe("pending");
      expect(await subject.tokens.byHash(hashToken(first.text))).toBeNull();
      expect(await subject.tokens.byHash(hashToken(other.text))).not.toBeNull();
      expect(
        await subject.tokens.revoke({
          id: first.token.id,
          reason: "operator",
          now: at(3),
        }),
      ).toBeNull();
      expect(
        await subject.tokens.revoke({
          id: crypto.randomUUID(),
          reason: "operator",
          now: at(3),
        }),
      ).toBeNull();
    }, 60_000);

    test("a token taken back leases nothing, though its caller was let in before", async () => {
      const gone = await enroll("runtime-a");
      const live = await enroll("runtime-b");
      await subject.tokens.revoke({
        id: gone.token.id,
        reason: "operator",
        now: at(1),
      });
      const waiting = await queueTurn(at(2));

      expect(
        await subject.queue.lease({
          runtimeId: conversationRuntimeIdSchema.parse(gone.runtimeId),
          now: at(2),
          leaseMs: CONVERSATION_TURN_LEASE_MS,
          token: callerOf(gone.token),
        }),
      ).toBeNull();
      expect(await outcome(waiting.turn_id)).toBe("pending");

      const taken = await subject.queue.lease({
        runtimeId: conversationRuntimeIdSchema.parse(live.runtimeId),
        now: at(2),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
        token: callerOf(live.token),
      });
      expect(taken?.turn_id).toBe(waiting.turn_id);
    }, 60_000);

    test("a Pod an operator revoked enrols no more; the seat's next Pod does", async () => {
      const podUid = crypto.randomUUID();
      const first = await enroll("werft-runtime-0", {
        kind: "kubernetes",
        podUid,
      });
      await subject.tokens.revoke({
        id: first.token.id,
        reason: "operator",
        now: at(1),
      });

      expect(
        await subject.tokens.enroll({
          tokenHash: hashToken(bearer()),
          seat: "werft-runtime-0",
          runtimeId: crypto.randomUUID(),
          via: { kind: "kubernetes", podUid },
          now: at(2),
        }),
      ).toEqual({ outcome: "seat_revoked" });
      const next = await enroll(
        "werft-runtime-0",
        { kind: "kubernetes", podUid: crypto.randomUUID() },
        at(2),
      );
      expect(next.token).toMatchObject({
        seat: "werft-runtime-0",
        enrolledVia: "kubernetes",
      });
    }, 60_000);

    test("a hostname an operator revoked enrols no more through the socket; another does", async () => {
      const first = await enroll("3f2a9c1d7b44");
      await subject.tokens.revoke({
        id: first.token.id,
        reason: "operator",
        now: at(1),
      });

      expect(
        await subject.tokens.enroll({
          tokenHash: hashToken(bearer()),
          seat: "3f2a9c1d7b44",
          runtimeId: crypto.randomUUID(),
          via: { kind: "socket" },
          now: at(2),
        }),
      ).toEqual({ outcome: "seat_revoked" });
      expect(
        (await enroll("9b1e0c5a2d77", { kind: "socket" }, at(2))).token,
      ).toMatchObject({ seat: "9b1e0c5a2d77", enrolledVia: "socket" });
    }, 60_000);

    for (const reason of ["misuse", "left"] as const) {
      test(`a seat whose token was taken back as ${reason} enrols again`, async () => {
        const first = await enroll("runtime-a");
        await subject.tokens.revoke({
          id: first.token.id,
          reason,
          now: at(1),
        });
        const again = await enroll("runtime-a", { kind: "socket" }, at(2));
        expect(again.replaced).toEqual([]);
        expect(
          await subject.tokens.byHash(hashToken(again.text)),
        ).not.toBeNull();
      }, 60_000);
    }

    test("a token's last use is the last time its runtime asked for a turn", async () => {
      const { token } = await enroll("runtime-a");
      const read = async () =>
        (await subject.tokens.list()).find((row) => row.id === token.id);
      expect(await read()).toMatchObject({
        firstUsedAt: null,
        reportedAt: null,
        turnsAtOnce: null,
      });

      await subject.tokens.used({ id: token.id, now: at(5) });
      const once = await read();
      expect(once?.firstUsedAt?.toISOString()).toBe(at(5).toISOString());
      expect(once?.reportedAt?.toISOString()).toBe(at(5).toISOString());
      expect(once?.turnsAtOnce).toBeNull();

      await subject.tokens.used({ id: token.id, now: at(9), turnsAtOnce: 8 });
      const twice = await read();
      expect(twice?.firstUsedAt?.toISOString()).toBe(at(5).toISOString());
      expect(twice?.reportedAt?.toISOString()).toBe(at(9).toISOString());
      expect(twice?.turnsAtOnce).toBe(8);
    }, 60_000);

    test("only a token taken back that holds no turn is forgotten", async () => {
      const audit = () => ({
        userId: crypto.randomUUID(),
        workspaceId: crypto.randomUUID(),
        receiptId: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
      });
      const live = await enroll("runtime-a");
      expect(
        await subject.tokens.remove({ id: live.token.id, audit: audit() }),
      ).toEqual({ outcome: "live" });
      expect(
        await subject.tokens.remove({
          id: crypto.randomUUID(),
          audit: audit(),
        }),
      ).toEqual({ outcome: "unknown" });

      // An env token the environment stopped naming is taken back with its
      // turns left to run out.
      const env = bearer();
      await subject.tokens.adoptEnv([hashToken(env)], at(0));
      const envToken = await subject.tokens.byHash(hashToken(env));
      if (envToken === null) throw new Error("the env token was not adopted");
      await queueTurn(at(1));
      const turn = await subject.queue.lease({
        runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
        now: at(1),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
        token: callerOf({ ...live.token, ...envToken }),
      });
      expect(turn).not.toBeNull();
      await subject.tokens.adoptEnv([], at(2));
      expect(
        await subject.tokens.remove({ id: envToken.id, audit: audit() }),
      ).toEqual({ outcome: "holds_turns" });

      await subject.queue.endHeldByToken({ tokenId: envToken.id, now: at(3) });
      expect(
        await subject.tokens.remove({ id: envToken.id, audit: audit() }),
      ).toMatchObject({ outcome: "removed", token: { id: envToken.id } });
      expect((await subject.tokens.list()).map((row) => row.id)).toEqual([
        live.token.id,
      ]);
    }, 60_000);

    test("the list has live tokens first, then the newest", async () => {
      const oldest = await enroll("runtime-a", { kind: "socket" }, at(0));
      const revoked = await enroll("runtime-b", { kind: "socket" }, at(1));
      const newest = await enroll("runtime-c", { kind: "socket" }, at(2));
      await subject.tokens.revoke({
        id: revoked.token.id,
        reason: "operator",
        now: at(3),
      });
      expect((await subject.tokens.list()).map((row) => row.id)).toEqual([
        newest.token.id,
        oldest.token.id,
        revoked.token.id,
      ]);
      expect(
        (await subject.queue.heldByToken()).get(newest.token.id),
      ).toBeUndefined();
      await hold(newest, at(4));
      expect((await subject.queue.heldByToken()).get(newest.token.id)).toBe(1);
    }, 60_000);

    const live = (now: Date) =>
      liveRuntimes({ rows: subject.tokens, queue: subject.queue, now });
    const asked = async (seat: string, when: Date, turnsAtOnce?: number) => {
      const holder = await enroll(seat);
      await subject.tokens.used({
        id: holder.token.id,
        now: when,
        ...(turnsAtOnce === undefined ? {} : { turnsAtOnce }),
      });
      return holder;
    };

    test("a seat taken back, or one that neither asked lately nor holds a turn, is not counted", async () => {
      await asked("runtime-a", at(1_000), 8);
      await asked("runtime-b", at(1_000), 8);
      const revoked = await asked("runtime-c", at(1_000), 8);
      await subject.tokens.revoke({
        id: revoked.token.id,
        reason: "operator",
        now: at(1_000),
      });
      // Its lease ran out long ago, and no sweep has ended it.
      await hold(await asked("runtime-d", at(0), 8), at(1));
      await enroll("runtime-e");

      expect(await live(at(1_000))).toEqual({
        runtimes: 2,
        turnsAtOnce: 16,
        reportedAt: at(1_000),
      });
      const stale = at(1_000).getTime() + CONVERSATION_RUNTIME_STALE_MS;
      expect((await live(new Date(stale))).runtimes).toBe(2);
      expect(await live(new Date(stale + 1))).toEqual({
        runtimes: 0,
        turnsAtOnce: null,
        reportedAt: null,
      });
    }, 60_000);

    test("a runtime whose turns all run long is still counted", async () => {
      await hold(await asked("runtime-a", at(0)), at(500));

      expect(await live(at(600))).toEqual({
        runtimes: 1,
        turnsAtOnce: null,
        reportedAt: at(0),
      });
    }, 60_000);
  });
}
