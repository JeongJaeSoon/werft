import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import { WorkerGatewayError } from "@werft-ai/platform";
import { storageFailureFields } from "../app.ts";
import type { EgressAuthorizerDeps } from "./deps.ts";
import { problem, undecided } from "./http.ts";

/**
 * A grant marked `private` as it goes to the proxy: with the word that
 * the installation's hosts are told again when asked, where they are.
 */
function rechecked(
  privateDeny: EgressAuthorizerDeps["privateDeny"],
  outcome: unknown,
): unknown {
  if (privateDeny === undefined) return outcome;
  const upstream = (outcome as { upstream?: unknown } | null)?.upstream;
  if (
    typeof upstream !== "object" ||
    upstream === null ||
    (upstream as { allow?: unknown }).allow !== "private"
  ) {
    return outcome;
  }
  return { ...(outcome as object), upstream: { ...upstream, recheck: true } };
}

export async function answerWithinDeadline(
  deps: Pick<
    EgressAuthorizerDeps,
    "logger" | "privateDeny" | "storagePressure"
  >,
  deadlineMs: number,
  work: () => Promise<unknown>,
  fields: Record<string, string | undefined>,
): Promise<Response> {
  const deadline = new RequestDeadline(performance.now() + deadlineMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => resolve("expired"), deadlineMs);
  });
  const answered = runWithDeadline(deadline, work);
  try {
    const outcome = await Promise.race([answered, expired]);
    if (outcome === "expired") {
      deadline.expire();
      answered.catch(() => {});
      deps.logger.warn("Egress authorization deadline exceeded", {
        purpose: fields.purpose,
        deadline_ms: deadlineMs,
      });
      return undecided("Authorization timed out");
    }
    deadline.finish();
    if (outcome instanceof Response) return outcome;
    // The object store's grant denies every host of the installation's but
    // its own, which the route a recheck asks would name again.
    return Response.json(
      fields.purpose === "object_store"
        ? outcome
        : rechecked(deps.privateDeny, outcome),
    );
  } catch (error) {
    if (error instanceof WorkerGatewayError) {
      // The reason, never the token: a refused token is still a secret
      // that may belong to a live attempt.
      deps.logger.info("Egress authorization refused", {
        ...fields,
        status: error.status,
        code: error.code,
        ...(fields.purpose === "object_store" ? { reason: error.message } : {}),
        ...(error.reasonCode === undefined
          ? {}
          : { reason_code: error.reasonCode }),
      });
      // Retryable and named: what the gateway could not tell this once
      // (the installation's own addresses, for a private upstream's deny
      // list). No decision, as when the store cannot be read.
      if (
        error.status === 503 &&
        error.retryable &&
        error.reasonCode !== undefined
      ) {
        return undecided(error.message, error.reasonCode);
      }
      if (error.receiptId !== undefined || error.reasonCode !== undefined) {
        return Response.json(
          {
            code: error.code,
            message: error.message,
            // Said outright: a 503 that names no retry has always read as
            // the authorizer being down, which asking again may mend.
            ...(error.status === 503 && !error.retryable
              ? { retryable: false }
              : {}),
            ...(error.receiptId === undefined
              ? {}
              : { receipt_id: error.receiptId }),
            ...(error.reasonCode === undefined
              ? {}
              : {
                  details: {
                    ...error.details,
                    reason_code: error.reasonCode,
                  },
                }),
          },
          { status: error.status },
        );
      }
      return problem(error.status, error.code, error.message);
    }
    const storage = storageFailureFields(error, deps.storagePressure);
    if (storage !== null) {
      deps.logger.warn("Egress authorization undecided: storage unavailable", {
        purpose: fields.purpose,
        ...storage,
      });
      return undecided("Authorization unavailable");
    }
    deps.logger.error("Egress authorization failed", {
      purpose: fields.purpose,
      error: error instanceof Error ? error.name : "error",
    });
    return problem(503, "BACKEND_UNAVAILABLE", "Authorization unavailable");
  } finally {
    clearTimeout(timer);
  }
}
