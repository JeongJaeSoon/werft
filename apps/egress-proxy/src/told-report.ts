import { type AgentError, agentError } from "@werft-ai/contracts/agent-error";
import { agentTellingOf, isAgentErrorCode } from "@werft-ai/contracts/errors";
import { NOT_CONNECTED } from "./agent-reply.ts";
import { routeOf } from "./credential-route.ts";
import { toldIn } from "./credential-told.ts";
import { egressTraceIdOf } from "./denial-report.ts";
import {
  type Asked,
  type Refusal,
  type RefusalJournal,
  refusalIn,
} from "./environment-witness.ts";
import type { ProxyLogger } from "./logger.ts";
import { agedReadOf } from "./package-security/package-age-registries.ts";
import type { ClientState } from "./proxy-state.ts";
import { reportable } from "./proxy-words.ts";
import type { EgressPurpose } from "./purposes.ts";
import type { ProxyAuthorization } from "./request.ts";
import { unawaited } from "./unawaited.ts";
import type { UnlistedReply } from "./unlisted.ts";

/**
 * What this proxy told an agent, kept by the API: many a client shows no more
 * of a refusal than its status, so the worker reads it back and puts it under
 * the command's output.
 */

/** `names` are what a command or its output calls what was stopped. */
export type Told = { error: AgentError; names: readonly string[] };

/**
 * Settles once the API has it, or gave no answer in time: the agent's client
 * is answered after, so the command that asked does not end first. Undefined
 * when there is nothing to keep.
 */
export type TellAgent = {
  (token: string, told: readonly Told[]): Promise<void> | undefined;
  /**
   * A connection to `host` was made: what the token's agent was told before of
   * not reaching it no longer holds. Undefined when it was told nothing.
   */
  reached?(token: string | undefined, host: string): Promise<void> | undefined;
};

export const TOLD_ERRORS_PATH = "/told-errors";
/** As many as one report carries. */
export const TOLD_AT_ONCE = 50;
const DEFAULT_WAIT_MS = 250;
const DEFAULT_TIMEOUT_MS = 5_000;
/** Reports past this many in flight are dropped, not queued. */
const DEFAULT_MAX_IN_FLIGHT = 32;

/** Addresses not reached that are kept in mind; the oldest goes first. */
const MAX_UNREACHED = 1_000;

const isUnreached = ({ error }: Told): boolean =>
  NOT_CONNECTED.has(error.code) || error.code === "address_unreached";

/** What the other service answered, its client says itself. */
const isWerfts = (told: Told): boolean => {
  const code = told.error.code.toUpperCase();
  return (
    isUnreached(told) ||
    !isAgentErrorCode(code) ||
    agentTellingOf(code).actor === "werft"
  );
};

export function createToldReporter(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  waitMs?: number;
  timeoutMs?: number;
  maxInFlight?: number;
}): TellAgent {
  const url = new URL(TOLD_ERRORS_PATH, options.authorizerUrl);
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  // A client that asks for the same thing many times over at once.
  const inFlight = new Map<string, Promise<void>>();
  const post = async (body: string): Promise<void> => {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (!response.ok) {
        options.logger.warn("Told error report refused", {
          status: response.status,
        });
      }
    } catch (error) {
      options.logger.warn("Told error report failed", { error });
    }
  };
  /** Undefined where it was dropped. */
  const send = (
    report: object,
    after?: Promise<void>,
  ): Promise<void> | undefined => {
    const body = JSON.stringify(report);
    const sending = inFlight.get(body);
    if (sending !== undefined) return sending;
    if (inFlight.size >= maxInFlight) {
      options.logger.warn("Told error report dropped", {
        reason: "too many in flight",
      });
      return undefined;
    }
    const sent = (after ?? Promise.resolve())
      .then(() => post(body))
      .finally(() => inFlight.delete(body));
    inFlight.set(body, sent);
    return sent;
  };
  const awhile = (sent: Promise<void> | undefined) =>
    sent && Promise.race([sent, Bun.sleep(options.waitMs ?? DEFAULT_WAIT_MS)]);
  const keyOf = (token: string, name: string) => JSON.stringify([token, name]);
  /** The report of each address an agent was last told it did not reach. */
  const unreached = new Map<string, Promise<void>>();
  const tell: TellAgent = (token, all) => {
    const told = all.filter(isWerfts).slice(0, TOLD_AT_ONCE);
    if (told.length === 0) return undefined;
    const sent = send({ token, told });
    if (sent === undefined) return undefined;
    for (const one of told) {
      const [name] = one.names;
      if (name === undefined || !isUnreached(one)) continue;
      const key = keyOf(token, name);
      unreached.delete(key);
      unreached.set(key, sent);
      const [oldest] = unreached.keys();
      if (unreached.size > MAX_UNREACHED && oldest !== undefined) {
        unreached.delete(oldest);
      }
    }
    return awhile(sent);
  };
  tell.reached = (token, host) => {
    const key = token === undefined ? undefined : keyOf(token, host);
    const told = key === undefined ? undefined : unreached.get(key);
    if (key === undefined || told === undefined) return undefined;
    unreached.delete(key);
    // An API from before this takes no such report, and keeps what it has.
    return awhile(send({ token, told: [], reached: [host] }, told));
  };
  return tell;
}

/** What the forward proxy was asked for, and by whom. */
export type Asker = { host: string; proxyAuthorization: ProxyAuthorization };

/** The forward proxy's answer to `asked`, written once it is kept. */
export function tellThen(
  logger: ProxyLogger,
  tell: TellAgent | undefined,
  state: ClientState,
  asked: Asker | undefined,
  { error }: UnlistedReply,
  write: () => void,
  failed: () => void,
): void {
  const token =
    asked !== undefined && reportable(asked.host)
      ? (state.inspect?.token ?? egressTraceIdOf(asked.proxyAuthorization()))
      : undefined;
  const kept =
    asked === undefined || error === undefined || token === undefined
      ? undefined
      : tell?.(token, [{ error, names: [asked.host] }]);
  if (kept === undefined) write();
  else {
    const told = async () => {
      await kept;
      if (state.phase !== "closed") write();
    };
    unawaited(logger, "told error", told, failed);
  }
}

/** A client that did not take this proxy's certificate shows only that. */
export function tellCertificateRefused(
  logger: ProxyLogger,
  tell: TellAgent | undefined,
  { host, token }: { host: string; token: string | undefined },
): void {
  if (token === undefined) return;
  const error = agentError("LOCAL_CERTIFICATE_REFUSED", { fill: { host } });
  unawaited(logger, "told error", () =>
    tell?.(token, [{ error, names: [host] }]),
  );
}

/** What a client's output calls what a credential route was asked for. */
function namesOf(url: URL, method: string): string[] {
  const route = routeOf(method, url.pathname, url.search);
  if (route?.repository !== undefined)
    return [`repository/${route.repository}`];
  if (route?.registry === undefined) return [];
  const read = agedReadOf(route.registry, route.path);
  return read !== null && "name" in read ? [read.name] : [];
}

export type AnswersHeard = {
  /** Where what a route told an agent is kept; nowhere when absent. */
  tellAgent?: TellAgent;
  /** Where every refusal is noted, by who asked; nowhere when absent. */
  refusals?: RefusalJournal;
};

/**
 * `answer`, with its request noted as passed once its last byte is given. A
 * client that left, or a body that broke off, leaves it not passed.
 */
function noted(
  method: string,
  asked: Asked,
  refusal: Refusal | null,
  answer: Response,
  left: AbortSignal,
  purpose: EgressPurpose | undefined,
): Response {
  if (refusal !== null) asked.refused(refusal);
  if (refusal !== null || left.aborted) return answer;
  left.addEventListener("abort", () => asked.refused({ kind: "unanswered" }));
  // A preparation is given nothing else, and a model's words are not counted.
  const counted = purpose === "packages" || purpose === "repository";
  // Such an answer is its head alone, and the body given with it is not read.
  const bodiless = method === "HEAD" || [204, 304].includes(answer.status);
  if (answer.body === null || bodiless || !counted) {
    asked.passed();
    return answer;
  }
  return new Response(
    answer.body.pipeThrough(new TransformStream({ flush: asked.passed })),
    answer,
  );
}

/** The credential routes' `handle`, each answer given once it is kept. */
export function telling<
  Server extends { requestIP(of: Request): { address: string } | null },
>(
  { tellAgent: tell, refusals }: AnswersHeard,
  tokenOf: (headers: Headers, purpose: EgressPurpose) => string | null,
  handle: (request: Request, server: Server) => Promise<Response>,
): (request: Request, server: Server) => Promise<Response> {
  return async (request, server) => {
    const { method, headers } = request;
    const url = new URL(request.url);
    const route = routeOf(method, url.pathname, url.search);
    const client = server.requestIP(request)?.address;
    // The object store's are of the worker itself, which reads them.
    const asked =
      client && route && route.purpose !== "object_store"
        ? refusals?.asked(client)
        : undefined;
    const answer = await handle(request, server);
    const error = toldIn(answer);
    const refusal = refusalIn(answer.status);
    const response =
      asked === undefined
        ? answer
        : noted(method, asked, refusal, answer, request.signal, route?.purpose);
    if (
      error === undefined &&
      refusal === null &&
      !(response.ok && tell?.reached)
    ) {
      return response;
    }
    if (tell === undefined || (error === undefined && refusal !== null)) {
      return response;
    }
    // A package manager that left no longer wants the package, as npm does
    // with its look for a newer npm: nothing it installs went unchecked.
    if (route?.purpose === "packages" && request.signal.aborted) {
      return response;
    }
    const token = route && (route.pathToken ?? tokenOf(headers, route.purpose));
    if (!token) return response;
    const names = namesOf(url, method);
    if (error !== undefined) await tell(token, [{ error, names }]);
    else if (names[0] !== undefined) await tell.reached?.(token, names[0]);
    return response;
  };
}
