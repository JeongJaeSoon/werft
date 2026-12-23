import type {
  ClaimInput,
  EgressClientAddress,
  EgressForwardBinding,
} from "@werft-ai/platform";
import { egressClientAddressOf } from "@werft-ai/platform";
import { and, eq, gt, isNull } from "drizzle-orm";
import { DB_NOW, type fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { workerCredentials } from "../schema.ts";

/**
 * The binding of an `egress_report` token until its worker binds it: no
 * address, so no `/forward` question is held to it.
 */
export const EGRESS_START_BIND_PENDING = "start_bind_pending";

/**
 * The attempt's `egress_report` row, waiting for the worker's own bind; none
 * when the claim issues no token.
 */
export function egressReportCredentials(
  input: Pick<ClaimInput, "egress">,
  attemptId: string,
  expiresAt: ReturnType<typeof fromDbNow>,
) {
  const { reportHash } = input.egress;
  if (reportHash === undefined) return [];
  return [
    {
      tokenHash: reportHash,
      attemptId,
      purpose: "egress_report" as const,
      binding: EGRESS_START_BIND_PENDING,
      expiresAt,
    },
  ];
}

/**
 * The `egress_report` token held to the address its worker bound it from,
 * before the worker's engine held it. Every proxy replica and every API
 * process reads that one address off the token's row. Nothing but the
 * worker's own bind writes it, and nothing here revokes the token.
 */
export function createPostgresEgressForwardBinding(
  db: Database,
): EgressForwardBinding {
  const named = (hash: Uint8Array) =>
    and(
      eq(workerCredentials.tokenHash, hash),
      eq(workerCredentials.purpose, "egress_report"),
    );
  const live = and(
    isNull(workerCredentials.revokedAt),
    gt(workerCredentials.expiresAt, DB_NOW),
  );

  async function compared(hash: Uint8Array, client: EgressClientAddress) {
    const [row] = await db
      .select({
        attemptId: workerCredentials.attemptId,
        binding: workerCredentials.binding,
      })
      .from(workerCredentials)
      .where(and(named(hash), live))
      .limit(1);
    if (row?.binding === EGRESS_START_BIND_PENDING) {
      return { outcome: "unbound" } as const;
    }
    const bound = row?.binding ? egressClientAddressOf(row.binding) : null;
    if (row === undefined || bound === null) {
      return { outcome: "gone" } as const;
    }
    return bound === client
      ? ({ outcome: "held" } as const)
      : ({ outcome: "elsewhere", attemptId: row.attemptId, bound } as const);
  }

  return {
    heldAt: (question) => compared(question.tokenHash, question.client),

    async start(question) {
      const taken = await db
        .update(workerCredentials)
        .set({ binding: question.client, startBoundAt: DB_NOW })
        .where(
          and(
            named(question.tokenHash),
            live,
            eq(workerCredentials.binding, EGRESS_START_BIND_PENDING),
          ),
        )
        .returning({ attemptId: workerCredentials.attemptId });
      if (taken.length > 0) return { outcome: "held" };
      // A bind sent again, after an answer that never reached the worker,
      // finds its own address.
      const found = await compared(question.tokenHash, question.client);
      return found.outcome === "unbound" ? { outcome: "gone" } : found;
    },
  };
}
