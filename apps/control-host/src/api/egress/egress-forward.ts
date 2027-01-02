import { isIP } from "node:net";
import type { ApiErrorCode } from "@werft-ai/contracts";
import {
  addEgressAccessBatch,
  createPostgresApiConnectionRequests,
  createPostgresEgressCaStore,
  createPostgresEgressForwardBinding,
  createPostgresEgressForwardMark,
  createPostgresEgressForwardRead,
  createPostgresToldErrors,
  type Database,
  endEgressRequests,
  findForWorkspace,
  githubLendRefusal,
  recordEgressAccess,
  recordEgressDenial,
  sessionGitHubApi,
} from "@werft-ai/db";
import { createPostgresEnvironmentRunStore } from "@werft-ai/db/environments";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createApiConnectionRequestService,
  createEgressForwardService,
  createEgressPreparationAnswer,
  createSecretPlaces,
  type EgressForwardOutcome,
  type EgressForwardService,
  type EgressMarkedBy,
  type EgressMarkRefusal,
  type EgressTraceElsewhere,
  egressClientAddressOf,
  type GitHubGate,
  hashToken,
  type SecretBox,
  type SessionToolsGate,
  signEgressLeaf,
} from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import {
  createEgressAccessHandler,
  EGRESS_ACCESSES_PATH,
} from "./egress-accesses.ts";
import {
  createEgressConnectionRequestHandler,
  EGRESS_CONNECTION_REQUEST_PATH,
} from "./egress-connection-request.ts";
import { egressCredentialRoutesOf } from "./egress-credential-route.ts";
import {
  createEgressDenialHandler,
  DNS_NAME,
  routeEgressDenials,
} from "./egress-denials.ts";
import { createEgressLeafHandler, EGRESS_LEAF_PATH } from "./egress-leaf.ts";
import {
  createEgressRequestEndsHandler,
  EGRESS_REQUEST_ENDS_PATH,
} from "./egress-request-ends.ts";
import { type ProxyToken, proxyBearer } from "./proxy-bearer.ts";
import {
  createToldErrorsHandler,
  EGRESS_TOLD_ERRORS_PATH,
} from "./told-errors.ts";

/**
 * Where the egress proxy asks about a destination off its lists: does the
 * workspace of the attempt whose egress trace ID it read allow it; and
 * where it sends on a worker's bind of that ID to the address it saw;
 * where it asks whose request a destination on its own lists is before it
 * dials it, marking no turn, found by the ID or, for a request without
 * one, by the peer's address;
 * and whose attempt an ID it let a connection through on is. On
 * the authorizer's listener, behind the proxy's bearer, beside the denial
 * reports.
 */
export const EGRESS_FORWARD_PATH = "/forward";

const MAX_BODY_BYTES = 4096;
// Inside the proxy's five seconds, so a slow answer is a 503 it can read.
const ANSWER_DEADLINE_MS = 4_000;

const tokenSchema = z.string().min(1).max(512);

const clientSchema = z
  .string()
  .max(64)
  .transform((client, context) => {
    const address = egressClientAddressOf(client);
    if (address === null) {
      context.addIssue({ code: "custom", message: "not an address" });
      return z.NEVER;
    }
    return address;
  });

const questionSchema = z
  .object({
    token: tokenSchema,
    host: z.string().refine((host) => isIP(host) !== 0 || DNS_NAME.test(host)),
    port: z.number().int().min(1).max(65_535),
    // The connection's peer, compared with the address the worker bound.
    client: clientSchema,
    // What the asking proxy keeps to. Without "entry-rules" it holds no
    // method or path, so an address with an entry naming one stays shut;
    // without "reads-only", every address to an attempt that only reads.
    features: z.array(z.string().min(1).max(64)).max(16).optional(),
  })
  .strict();

// The worker's own bind, sent on by the proxy with the peer it saw. Answered
// `{ bound }` only: a refusal says nothing of why.
const startSchema = z
  .object({ token: tokenSchema, client: clientSchema, start: z.literal(true) })
  .strict();

// A destination on the proxy's own lists, asked about before the proxy dials
// it; no turn is marked. Answered `{ decision }`, as a question is, an allow
// with whose request it was seen as (`marked`), for the audit line.
const markSchema = questionSchema
  .omit({ features: true })
  .extend({ mark: z.literal(true) });

// The same for a request that carried no token: every attempt bound to the
// address it came from is seen as asking; nothing is marked. When more than
// one is bound there, it is refused as `shared_address`.
const addressMarkSchema = markSchema.omit({ token: true });

// Whose attempt a connection the proxy let through is, for its log line.
// Answered `{ identity }`, null when the token names no one from `client`.
const whoSchema = z
  .object({ token: tokenSchema, client: clientSchema, who: z.literal(true) })
  .strict();

/**
 * The operator's warning about a trace ID held to another address: both
 * addresses, which the session's own list leaves out as the installation's
 * own network.
 */
export function egressTraceElsewhereLine(
  shown: EgressTraceElsewhere,
): [string, Record<string, unknown>] {
  return [
    "Egress trace ID refused: it is held to another address",
    {
      attempt_id: shown.attemptId,
      bound_address: shown.boundAddress,
      asking_address: shown.askingAddress,
    },
  ];
}

export function createEgressForwardHandler(deps: {
  service: Omit<EgressForwardService, "answer"> & {
    answer(
      question: Parameters<EgressForwardService["answer"]>[0] & {
        /** The proxy judges a preparation's requests by more than addresses. */
        preparations?: boolean;
      },
    ): Promise<EgressForwardOutcome>;
  };
  logger: StructuredLogger;
  token: ProxyToken;
  deadlineMs?: number;
}): (request: Request) => Promise<Response> {
  const fromProxy = proxyBearer(deps.token);
  const deadlineMs = deps.deadlineMs ?? ANSWER_DEADLINE_MS;
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(deps.logger, status, code, message);
  const unavailable = (message: string): Response =>
    listenerProblem(deps.logger, 503, "BACKEND_UNAVAILABLE", message, {
      "retry-after": "1",
    });

  async function answerStart(
    question: z.output<typeof startSchema>,
  ): Promise<Response> {
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deadlineMs,
      );
    });
    try {
      // `elsewhere`: held to another address, which bound it first.
      const answer = await Promise.race([
        deps.service.start({
          tokenHash: hashToken(question.token),
          client: question.client,
        }),
        late,
      ]);
      deps.logger.info("Egress trace ID bind answered", {
        ...answer,
        answer_ms: Math.round(performance.now() - started),
      });
      return Response.json(answer);
    } catch (error) {
      deps.logger.warn("Egress trace ID bind not answered", {
        error,
      });
      return unavailable("The token could not be bound");
    } finally {
      clearTimeout(timer);
    }
  }

  // Asked once for every connection the proxy opens, so an answer writes no
  // line of its own; only one that fails does.
  async function answerWho(
    question: z.output<typeof whoSchema>,
  ): Promise<Response> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deadlineMs,
      );
    });
    try {
      const answer = await Promise.race([
        deps.service.who({
          tokenHash: hashToken(question.token),
          client: question.client,
        }),
        late,
      ]);
      return Response.json(answer);
    } catch (error) {
      deps.logger.warn("Egress identity question not answered", {
        error,
      });
      return unavailable("The token's attempt could not be read");
    } finally {
      clearTimeout(timer);
    }
  }

  // Asked for every connection to a listed destination: only a refusal or a
  // failure writes a line.
  async function answerMark(
    question: { host: string; port: number },
    marking: () => Promise<EgressMarkedBy | EgressMarkRefusal>,
  ): Promise<Response> {
    const { host, port } = question;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deadlineMs,
      );
    });
    try {
      const marked = await Promise.race([marking(), late]);
      // A shared address names no session, so its refusal is this line
      // alone, on no session's denial list.
      if (
        marked === "stale" ||
        marked === "shared_address" ||
        marked === "closed"
      ) {
        deps.logger.info("Forward mark refused", {
          host,
          port,
          reason: marked,
        });
        // The proxy reads two reasons, and refuses alike for either.
        const reason = marked === "closed" ? "stale" : marked;
        return Response.json({ decision: "deny", reason });
      }
      // Whose request it was seen as, for the proxy's "Egress allowed" line.
      return Response.json({ decision: "allow", marked });
    } catch (error) {
      deps.logger.warn("Forward mark not written", {
        host,
        port,
        error,
      });
      return unavailable("The turn could not be marked");
    } finally {
      clearTimeout(timer);
    }
  }

  return async (request) => {
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only");
    }
    if (!fromProxy(request)) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return problem(400, "BAD_REQUEST", "Body is not JSON");
    }
    const start = startSchema.safeParse(body);
    if (start.success) return answerStart(start.data);
    const who = whoSchema.safeParse(body);
    if (who.success) return answerWho(who.data);
    const mark = markSchema.safeParse(body);
    if (mark.success) {
      const { token, host, port, client } = mark.data;
      return answerMark(mark.data, () =>
        deps.service.mark({ tokenHash: hashToken(token), host, port, client }),
      );
    }
    const byAddress = addressMarkSchema.safeParse(body);
    if (byAddress.success) {
      const { client } = byAddress.data;
      return answerMark(byAddress.data, () => deps.service.markAt({ client }));
    }
    const parsed = questionSchema.safeParse(body);
    if (!parsed.success) {
      return problem(400, "BAD_REQUEST", "Not a forward question");
    }
    const { token, host, port, client, features } = parsed.data;
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deadlineMs,
      );
    });
    try {
      const outcome = await Promise.race([
        deps.service.answer({
          tokenHash: hashToken(token),
          host,
          port,
          client,
          entryRules: features?.includes("entry-rules") === true,
          apiConnections: features?.includes("api-connections") === true,
          readsOnly: features?.includes("reads-only") === true,
          preparations: features?.includes("preparations") === true,
          comparing: features?.includes("comparing") === true,
        }),
        late,
      ]);
      const fields = {
        host,
        port,
        answer_ms: Math.round(performance.now() - started),
      };
      if (outcome.kind === "unavailable") {
        deps.logger.warn("Forward question not judged", {
          ...fields,
          reason_code: outcome.reasonCode,
        });
        return unavailable("This installation's own hosts are not told yet");
      }
      deps.logger.info("Forward question answered", {
        ...fields,
        decision: outcome.answer.decision,
        ...(outcome.answer.decision === "deny"
          ? { reason: outcome.answer.reason }
          : { network: outcome.answer.network }),
      });
      return Response.json(outcome.answer);
    } catch (error) {
      deps.logger.warn("Forward question not answered", {
        host,
        port,
        error,
      });
      return unavailable("The allowed addresses could not be read");
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * The authorizer's listener with the proxy's own asks taken off the front:
 * a refused destination, the question about one off its lists, a batch of
 * its access counts, and a leaf certificate for a host it inspects.
 */
export function routeEgressReports(
  deps: {
    db: Database;
    logger: StructuredLogger;
    token: ProxyToken;
    installationHosts: () => Promise<readonly string[] | null>;
    /** Where the object store route sends; null with checkpoints off. */
    objectStoreUrl: string | null;
    secretKey: SecretBox;
    tools: SessionToolsGate;
    github: Pick<GitHubGate, "sessionGrant">;
  },
  rest: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  const { db, logger, token } = deps;
  const record = (report: Parameters<typeof recordEgressDenial>[1]) =>
    recordEgressDenial(db, report, logger);
  const credential = egressCredentialRoutesOf(db, deps.objectStoreUrl);
  const judging = {
    credentialRoute: credential.route,
    credentialHosts: credential.hosts,
    modelEndpoint: credential.modelEndpoint,
    installationHosts: deps.installationHosts,
  };
  const service = createEgressForwardService({
    ...judging,
    read: createPostgresEgressForwardRead(db),
    binding: createPostgresEgressForwardBinding(db),
    mark: createPostgresEgressForwardMark(db),
    recordAccess: (access) =>
      recordEgressAccess(db, { ...access, route: "forward", routeRef: null }),
    shownElsewhere: (shown) => logger.warn(...egressTraceElsewhereLine(shown)),
    takesSecret: createSecretPlaces({
      caller: createPostgresApiConnectionRequests(
        db,
        () => deps.secretKey,
        logger,
      ).caller,
      tools: deps.tools,
    }),
    recordDenial: record,
    recordFailed: (error) =>
      logger.warn("Egress denial not recorded", {
        error,
      }),
  });
  // No session has a preparation's id, so the sessions' reads know none.
  const preparations = createPostgresEnvironmentRunStore(db);
  const ofPreparation = createEgressPreparationAnswer({
    ...judging,
    asking: preparations.asking,
    find: (where) => findForWorkspace(db, where),
  });
  const forward = createEgressForwardHandler({
    service: {
      ...service,
      async answer(question) {
        const outcome = await service.answer(question);
        const unknown =
          outcome.kind === "answer" &&
          outcome.answer.decision === "deny" &&
          outcome.answer.reason === "stale";
        return (
          (unknown && question.preparations
            ? await ofPreparation(question)
            : null) ?? outcome
        );
      },
      async start(question) {
        const answer = await service.start(question);
        if (answer.bound || answer.elsewhere) return answer;
        const of = await preparations.bind(question.tokenHash, question.client);
        return of === "bound"
          ? { bound: true }
          : { bound: false, elsewhere: of === "elsewhere" };
      },
    },
    logger,
    token,
  });
  const masterKey = () => deps.secretKey;
  const authorities = createPostgresEgressCaStore(db, masterKey);
  const connectionRequest = createEgressConnectionRequestHandler({
    answer: createApiConnectionRequestService({
      store: createPostgresApiConnectionRequests(db, masterKey, logger),
      secretKey: masterKey,
      tools: deps.tools,
      holds: (question) => service.mark(question),
      github: {
        api: (sessionId, at) => sessionGitHubApi(db, sessionId, at),
        refusal: (caller) => githubLendRefusal(db, caller),
        readToken: async (sessionId, wanted, at) => {
          const grant = await deps.github.sessionGrant?.(sessionId, wanted, at);
          return grant?.credential.password ?? null;
        },
      },
      refusalNotKept: (error) =>
        logger.warn("Egress denial not recorded", {
          // The name only: a driver's message can carry a statement's values.
          error: error instanceof Error ? error.name : "unknown",
        }),
    }),
    logger,
    token,
  });
  const leaf = createEgressLeafHandler({
    sign: (input) => signEgressLeaf(authorities, input),
    logger,
    token,
  });
  const accesses = createEgressAccessHandler({
    add: (batch) => addEgressAccessBatch(db, batch),
    logger,
    token,
  });
  const requestEnds = createEgressRequestEndsHandler({
    end: (ends) => endEgressRequests(db, ends),
    logger,
    token,
  });
  const toldErrors = createToldErrorsHandler({
    keep: createPostgresToldErrors(db).keepByToken,
    logger,
    token,
  });
  return routeEgressDenials(
    createEgressDenialHandler({ record, logger, token }),
    (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === EGRESS_TOLD_ERRORS_PATH) return toldErrors(request);
      if (pathname === EGRESS_FORWARD_PATH) return forward(request);
      if (pathname === EGRESS_ACCESSES_PATH) return accesses(request);
      if (pathname === EGRESS_REQUEST_ENDS_PATH) return requestEnds(request);
      if (pathname === EGRESS_CONNECTION_REQUEST_PATH) {
        return connectionRequest(request);
      }
      return pathname === EGRESS_LEAF_PATH ? leaf(request) : rest(request);
    },
  );
}
