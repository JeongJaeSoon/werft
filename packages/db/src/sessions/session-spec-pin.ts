import {
  permissionModeOf,
  type SpecSource,
  specSourceSchema,
} from "@werft-ai/contracts";
import {
  type ReleaseSpecRecord,
  releaseSpecRecord,
  verifyReleaseSpec,
  type WorkerBinding,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import type { SessionRow } from "./fence.ts";

/** The four `sessions` spec columns, written together (`sessions_spec_check`). */
export type SessionSpecPin = {
  specSource: ReleaseSpecRecord["spec_source"];
  specSourceDigest: string;
  runtimeSpec: ReleaseSpecRecord["runtime_spec"];
  specDigest: string;
};

/** A stored spec source as the read model shows it; null when it does not parse. */
export function specOf(stored: unknown): SpecSource | null {
  const parsed = specSourceSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/**
 * The session's spec, verified against its digests: what a claim runs. A
 * live session always holds one (`sessions_pin_required`), and the claim
 * binds only a session whose spec names a connection and model it runs, so
 * one that does not verify here is a broken row, never a guess.
 */
export function sessionSpecOf(
  session: Pick<
    SessionRow,
    | "id"
    | "model"
    | "specSource"
    | "runtimeSpec"
    | "specSourceDigest"
    | "specDigest"
  >,
): Pick<WorkerBinding, "spec" | "specDigest" | "model"> {
  const verdict = verifyReleaseSpec({
    spec_source: session.specSource,
    runtime_spec: session.runtimeSpec,
    spec_source_digest: session.specSourceDigest,
    spec_digest: session.specDigest,
  });
  if (!verdict.ok) {
    throw new Error(`session ${session.id} has no spec that verifies`);
  }
  return {
    spec: verdict.record.spec_source,
    specDigest: verdict.record.spec_digest,
    model: verdict.record.spec_source.model,
  };
}

function pinOf(record: ReleaseSpecRecord): SessionSpecPin {
  return {
    specSource: record.spec_source,
    specSourceDigest: record.spec_source_digest,
    runtimeSpec: record.runtime_spec,
    specDigest: record.spec_digest,
  };
}

/**
 * The release's verified spec with the session's model in place of the
 * release's, and the permission mode that model runs (`permissionModeOf`).
 * The release stays as it is. Null when the stored spec does not
 * verify: such a session is not given a guessed one.
 */
export function sessionPinFromRelease(
  stored: {
    spec_source: unknown;
    runtime_spec: unknown;
    spec_source_digest: unknown;
    spec_digest: unknown;
  },
  model: string | null,
): SessionSpecPin | null {
  const verdict = verifyReleaseSpec(stored);
  if (!verdict.ok) return null;
  const { spec_source: source } = verdict.record;
  if (model === null || model === source.model) return pinOf(verdict.record);
  return pinOf(
    releaseSpecRecord({
      ...source,
      model,
      permission_mode: permissionModeOf({ ...source, model }),
    }),
  );
}

/** The pin a new session starts with, read under the creating transaction. */
export async function newSessionPin(
  tx: Database,
  releaseId: string,
  model: string | null,
): Promise<SessionSpecPin | null> {
  const [row] = rowsOf<{
    spec_source: unknown;
    runtime_spec: unknown;
    spec_source_digest: unknown;
    spec_digest: unknown;
  }>(
    await tx.execute(sql`
      SELECT spec_source, runtime_spec, spec_source_digest, spec_digest
      FROM agent_releases WHERE id = ${releaseId}`),
  );
  return row === undefined ? null : sessionPinFromRelease(row, model);
}

/**
 * True when the session, brought back to a live status, would break the rule
 * `sessions_pin_required` enforces: a release, a pin, and a pin on the
 * session's own model. A caller that reactivates a stopped session asks
 * first, so it can refuse in its own words instead of failing on the trigger.
 */
export function pinRefusesLive(session: {
  agentReleaseId: string | null;
  runtimeSpec: Record<string, unknown> | null;
  model: string | null;
}): boolean {
  return (
    session.agentReleaseId === null ||
    session.runtimeSpec === null ||
    (session.runtimeSpec.model ?? null) !== session.model
  );
}
