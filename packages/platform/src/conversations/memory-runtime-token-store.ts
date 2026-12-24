import {
  type ConversationRuntimeRevocation,
  type ConversationRuntimeRevokeReason,
  type ConversationRuntimeTokenRecord,
  type ConversationRuntimeTokenStore,
  ENV_RUNTIME_TOKEN_SEAT,
} from "./ports/runtime-token-store.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
// `revokeReason` is null for a row the environment stopped naming.
type Row = Mutable<ConversationRuntimeTokenRecord>;

/**
 * The runtime tokens in this process's memory, by hash, under the same rules
 * as the table. For tests, and for an API given bearers by hand. `queue` is
 * the turn queue beside this store: it ends the turns a token taken back
 * holds, and says whether one still holds any.
 */
export function createMemoryConversationRuntimeTokenStore(
  options: {
    queue?: {
      endHeldByToken(input: {
        tokenId: string;
        now: Date;
      }): Promise<readonly string[]>;
      heldByToken(): Promise<Map<string, number>>;
    };
  } = {},
): ConversationRuntimeTokenStore {
  const rows = new Map<string, Row>();
  const keyOf = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
  const byId = (id: string) =>
    [...rows.entries()].find(([, row]) => row.id === id);
  const fresh = (now: Date) => ({
    id: crypto.randomUUID(),
    createdAt: now,
    firstUsedAt: null,
    turnsAtOnce: null,
    reportedAt: null,
    revokedAt: null,
    revokeReason: null,
  });
  const takeBack = async (
    row: Row,
    reason: ConversationRuntimeRevokeReason,
    now: Date,
  ): Promise<ConversationRuntimeRevocation> => {
    row.revokedAt = now;
    row.revokeReason = reason;
    return {
      token: { ...row },
      endedTurnIds:
        (await options.queue?.endHeldByToken({ tokenId: row.id, now })) ?? [],
    };
  };
  return {
    async adoptEnv(hashes, now) {
      const named = new Set(hashes.map(keyOf));
      let adopted = 0;
      let revoked = 0;
      let restored = 0;
      let stillRevoked = 0;
      for (const key of named) {
        const row = rows.get(key);
        if (row === undefined) {
          rows.set(key, {
            ...fresh(now),
            seat: ENV_RUNTIME_TOKEN_SEAT,
            origin: "env",
            runtimeId: null,
            enrolledVia: null,
            podUid: null,
          });
          adopted += 1;
        } else if (
          row.revokedAt !== null &&
          row.origin === "env" &&
          row.revokeReason === null
        ) {
          row.revokedAt = null;
          restored += 1;
        } else if (row.revokedAt !== null) {
          stillRevoked += 1;
        }
      }
      for (const [key, row] of rows) {
        if (row.origin === "env" && row.revokedAt === null && !named.has(key)) {
          row.revokedAt = now;
          revoked += 1;
        }
      }
      return { adopted, revoked, restored, stillRevoked };
    },
    async byHash(hash) {
      const row = rows.get(keyOf(hash));
      if (row === undefined || row.revokedAt !== null) return null;
      return {
        id: row.id,
        seat: row.seat,
        origin: row.origin,
        runtimeId: row.runtimeId,
      };
    },
    async enroll({ tokenHash, seat, runtimeId, via, now }) {
      const all = [...rows.values()];
      const revokedHere = all.some(
        (row) =>
          row.revokeReason === "operator" &&
          (via.kind === "kubernetes"
            ? row.podUid === via.podUid
            : row.enrolledVia === "socket" && row.seat === seat),
      );
      if (revokedHere) return { outcome: "seat_revoked" };
      const replaced: ConversationRuntimeRevocation[] = [];
      for (const row of all) {
        if (
          row.origin === "enrolled" &&
          row.seat === seat &&
          row.revokedAt === null
        ) {
          replaced.push(await takeBack(row, "reenrolled", now));
        }
      }
      const token: Row = {
        ...fresh(now),
        seat,
        origin: "enrolled",
        runtimeId,
        enrolledVia: via.kind,
        podUid: via.kind === "kubernetes" ? via.podUid : null,
      };
      rows.set(keyOf(tokenHash), token);
      return { outcome: "enrolled", token: { ...token }, replaced };
    },
    async revoke({ id, reason, now }) {
      const row = byId(id)?.[1];
      if (row === undefined || row.revokedAt !== null) return null;
      return takeBack(row, reason, now);
    },
    async used({ id, now, turnsAtOnce }) {
      const row = byId(id)?.[1];
      if (row === undefined || row.revokedAt !== null) return;
      row.firstUsedAt ??= now;
      row.reportedAt = now;
      if (turnsAtOnce !== undefined) row.turnsAtOnce = turnsAtOnce;
    },
    async remove({ id }) {
      const found = byId(id);
      if (found === undefined) return { outcome: "unknown" };
      const [key, row] = found;
      if (row.revokedAt === null) return { outcome: "live" };
      const held = (await options.queue?.heldByToken())?.get(id) ?? 0;
      if (held > 0) return { outcome: "holds_turns" };
      rows.delete(key);
      return { outcome: "removed", token: { ...row } };
    },
    async forgetSilent(before) {
      const held = await options.queue?.heldByToken();
      const gone = [...rows].filter(
        ([, row]) =>
          row.enrolledVia === "kubernetes" &&
          row.revokeReason !== "operator" &&
          row.revokeReason !== "misuse" &&
          (row.reportedAt ?? row.createdAt) < before &&
          (held?.get(row.id) ?? 0) === 0,
      );
      for (const [key] of gone) rows.delete(key);
      return gone.map(([, row]) => ({ ...row }));
    },
    async list() {
      return [...rows.values()]
        .map((row) => ({ ...row }))
        .sort(
          (a, b) =>
            Number(a.revokedAt !== null) - Number(b.revokedAt !== null) ||
            b.createdAt.getTime() - a.createdAt.getTime(),
        );
    },
  };
}
