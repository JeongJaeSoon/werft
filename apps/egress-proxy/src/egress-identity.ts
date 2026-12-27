import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { withDeadline } from "./deadline.ts";
import { egressTraceIdOf } from "./denial-report.ts";
import { createEgressBind } from "./egress-bind.ts";
import type { ForwardAllow, ForwardMarkedBy } from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressDecision } from "./policy.ts";
import type { ProxyAuthorization } from "./request.ts";
import { unawaited } from "./unawaited.ts";

/**
 * Whose attempt an allowed connection is, for its "Egress allowed" line. The
 * request's egress trace ID is a lookup key only the authorizer can
 * read, so it is asked there, once the connection stands: nothing the answer
 * does, or fails to do, moves whether or when a connection opens. The line
 * waits for the answer up to a deadline and is written without it past that.
 */

/** The shared logger's identity keys, `agent_id` apart, which stays a field. */
export type EgressIdentity = {
  workspace_id?: string;
  session_id: string;
  attempt_id: string;
  turn_id?: string;
  agent_id?: string;
};

/**
 * Why a line names no one, as its `identity_missing` says: the request
 * carried no token; the authorizer answered that the token names no one from
 * that address; or no answer could be read (a failure, an API from before the
 * question, the deadline).
 */
export type EgressIdentityMissing = "no_token" | "not_named" | "unanswered";

export type EgressWho = (
  token: string,
  client: string,
) => Promise<EgressIdentity | Exclude<EgressIdentityMissing, "no_token">>;

export type AllowedRequest = {
  kind: "connect" | "forward";
  host: string;
  port: number;
  proxyAuthorization: ProxyAuthorization;
};

/**
 * Who sent a line that names no one, by its peer address alone, which the
 * line never carries: `worker` for an address this proxy answered a bind
 * 200 for, or named an attempt from, within `WORKER_ADDRESS_MS`; else
 * `unknown`. Long enough to cover a tool that runs for minutes between the
 * engine's calls; a dead worker's address another container takes within
 * it is still counted a worker's.
 */
export type EgressSource = "worker" | "unknown";
export const WORKER_ADDRESS_MS = 10 * 60_000;

export type WorkerAddresses = {
  vouch: (client: string) => void;
  sourceOf: (client: string) => EgressSource;
};

export function createWorkerAddresses(
  now: () => number = Date.now,
): WorkerAddresses {
  const vouched = new Map<string, number>();
  const fresh = (at: number) => now() - at < WORKER_ADDRESS_MS;
  return {
    vouch: (client) => {
      for (const [address, at] of vouched) {
        if (!fresh(at)) vouched.delete(address);
      }
      vouched.set(client, now());
    },
    sourceOf: (client) => {
      const at = vouched.get(client);
      return at !== undefined && fresh(at) ? "worker" : "unknown";
    },
  };
}

export const IDENTITY_DEADLINE_MS = 2_000;
const MEMORY_MS = 5_000;
const MAX_ID_LENGTH = 128;
const OPTIONAL = ["workspace_id", "turn_id", "agent_id"] as const;

const idOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH
    ? value
    : undefined;

/** The answer's `identity`, field by field; null when it is not as told. */
export function identityOf(body: unknown): EgressIdentity | null {
  const said = (body as { identity?: unknown } | null)?.identity;
  if (typeof said !== "object" || said === null || Array.isArray(said)) {
    return null;
  }
  const fields = said as Record<string, unknown>;
  const session_id = idOf(fields.session_id);
  const attempt_id = idOf(fields.attempt_id);
  if (session_id === undefined || attempt_id === undefined) return null;
  const identity: EgressIdentity = { session_id, attempt_id };
  for (const key of OPTIONAL) {
    const value = idOf(fields[key]);
    if (value !== undefined) identity[key] = value;
  }
  return identity;
}

/**
 * Asks the authorizer's `/forward` whose a token is. An answer, a refusal
 * and a failure alike are remembered for five seconds, and a question in
 * flight is shared: a burst of connections from one attempt asks once.
 */
export function createEgressWho(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  askTimeoutMs?: number;
  memoryMs?: number;
  now?: () => number;
}): EgressWho {
  const url = new URL("/forward", options.authorizerUrl);
  const askMs = options.askTimeoutMs ?? IDENTITY_DEADLINE_MS;
  const memoryMs = options.memoryMs ?? MEMORY_MS;
  const now = options.now ?? (() => performance.now());
  const kept = new Map<
    string,
    { until: number; answer: ReturnType<EgressWho> }
  >();

  async function ask(token: string, client: string): ReturnType<EgressWho> {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ token, client, who: true }),
        redirect: "error",
        signal: AbortSignal.timeout(askMs),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        // An API from before the question refuses its shape: no line of ours.
        if (response.status !== 400 && response.status !== 404) {
          options.logger.warn("Egress identity could not be read", {
            status: response.status,
          });
        }
        return "unanswered";
      }
      const body: unknown = await response.json().catch(() => undefined);
      if ((body as { identity?: unknown } | null)?.identity === null) {
        return "not_named";
      }
      const identity = identityOf(body);
      if (identity !== null) return identity;
      options.logger.warn("Egress identity could not be read", {
        error: "the answer is not an identity",
      });
      return "unanswered";
    } catch (error) {
      options.logger.warn("Egress identity could not be read", {
        error,
      });
      return "unanswered";
    }
  }

  return (token, client) => {
    const at = now();
    for (const [key, one] of kept) if (one.until <= at) kept.delete(key);
    // A digest, so what is kept holds no token.
    const key = createHash("sha256")
      .update(`${token}\n${client}`)
      .digest("hex");
    const known = kept.get(key);
    if (known !== undefined) return known.answer;
    const answer = ask(token, client);
    kept.set(key, { until: at + memoryMs, answer });
    return answer;
  };
}

/**
 * Writes a connection's "Egress allowed" line: at once when there is no one
 * to ask about or nothing to ask with, else once `who` answers or the
 * deadline passes, with the identity that came or, where a proxy that asks
 * got none, why (`identity_missing`). `mark`, whose request a destination
 * on the proxy's own lists was seen as (nothing is marked there), is carried
 * as the API said it, never guessed.
 */
export function createAllowedLine(
  logger: ProxyLogger,
  who: EgressWho | undefined,
  deadlineMs = IDENTITY_DEADLINE_MS,
  workers: WorkerAddresses = createWorkerAddresses(),
): (
  request: AllowedRequest,
  client: string,
  address: string,
  scope: Extract<EgressDecision, { allowed: true }>["scope"],
  mark?: ForwardMarkedBy,
) => void {
  return (request, client, address, scope, mark) => {
    const fields = {
      address,
      host: request.host,
      method: request.kind,
      port: request.port,
      scope,
      ...(mark === undefined ? {} : { mark }),
    };
    if (who === undefined) {
      logger.info("Egress allowed", fields);
      return;
    }
    const unnamed = (identity_missing: EgressIdentityMissing): void =>
      logger.info("Egress allowed", {
        ...fields,
        identity_missing,
        source: workers.sourceOf(client),
      });
    const token = egressTraceIdOf(request.proxyAuthorization());
    if (token === undefined) {
      unnamed("no_token");
      return;
    }
    // As for a bind: with no peer the token is held to no one.
    if (isIP(client) === 0) {
      unnamed("not_named");
      return;
    }
    unawaited(logger, "allowed line", async () => {
      const answer = await withDeadline(
        who(token, client),
        deadlineMs,
        "no identity in time",
      ).catch(() => "unanswered" as const);
      if (typeof answer === "string") return unnamed(answer);
      // Bound to this address, as the authorizer just said.
      workers.vouch(client);
      logger.info("Egress allowed", { ...answer, ...fields });
    });
  };
}

/** The bind and the allowed line, sharing what each learns of workers. */
export function createEgressLines(
  logger: ProxyLogger,
  options: { forwardAllow?: ForwardAllow; who?: EgressWho },
) {
  const workers = createWorkerAddresses();
  return {
    bindToken: createEgressBind(options.forwardAllow, workers.vouch),
    allowedLine: createAllowedLine(logger, options.who, undefined, workers),
  };
}
