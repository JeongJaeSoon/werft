import {
  type AllowCheckRequest,
  INT4_MAX,
  type PendingControlRequest,
  type PendingControlResponse,
  type PostSessionAnswerRequest,
  type RepositoryAttachOrder,
  type TurnFile,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import type {
  DeliveredControl,
  PendingControlInput,
  PendingControlQuiet,
  PendingControlResult,
  SessionAllowInput,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import type {
  WorkerFence,
  WorkerTokenHash,
} from "./ports/worker-unit-of-work.ts";
import { fenceOf, rejected } from "./worker-gateway-heartbeat.ts";

/**
 * A turn polls every second whether or not anything waits, and the fenced
 * read locks the session row each time, the row every writer of the session
 * and the attempt's heartbeat queue behind. A poll that reports nothing asks
 * first, without a lock, whether that read would hand anything over. An
 * answer that lands after the question is the next poll's, as one that
 * lands between polls always was.
 */
export async function pollPendingControl(
  store: WorkerPendingStore,
  fence: WorkerFence,
  request: PendingControlRequest,
  // The question was already put by quietPoll and found something.
  asked = false,
): Promise<PendingControlResult> {
  const input = pendingControlInputOf(fence, request);
  if (!asked && !reports(request) && !(await store.pendingControlDue(input))) {
    return { outcome: "ok", answers: [], control: null };
  }
  return store.pendingControlAtomic(input);
}

/**
 * The same question, with the poll's bearer token judged in it, so a poll
 * with nothing to hand over borrows one connection for one statement. True
 * "empty" is an empty answer and "stale" the refusal the fenced read gives a
 * fence its session left; anything else (a token or fence that would be
 * refused another way, something to hand over) is "ask", for authenticate and
 * pollPendingControl, which answer it as they always did.
 */
function quietPoll(
  store: WorkerPendingStore,
  tokenHash: WorkerTokenHash,
  request: PendingControlRequest,
): Promise<PendingControlQuiet> {
  // A cursor past int4 fails the statement before any token is judged;
  // authenticate refuses a bad token first, as it always did.
  if (reports(request) || request.answers_after > INT4_MAX) {
    return Promise.resolve("ask");
  }
  return store.pendingControlQuiet({
    ...pendingControlInputOf(fenceOf(request), request),
    tokenHash,
  });
}

/**
 * The answer a poll that reports and finds nothing is given (a stale fence
 * throws its refusal), or null when quietPoll did not find it so. A session with no attachment waiting is
 * answered the way the gateway's attachOrders does.
 */
export async function quietAnswer(
  store: WorkerPendingStore,
  tokenHash: WorkerTokenHash,
  request: PendingControlRequest,
  withAttachments: boolean,
): Promise<PendingControlResponse | null> {
  const quiet = await quietPoll(store, tokenHash, request);
  if (quiet === "ask") return null;
  if (quiet === "stale") return rejected({ outcome: "stale_epoch" });
  return {
    ...(withAttachments ? { attachments: [] } : {}),
    control: null,
    answers: [],
  };
}

/** A poll that was handed something, as the worker reads it. */
export function pendingControlResponseOf(
  result: Extract<PendingControlResult, { outcome: "ok" }>,
  request: PendingControlRequest,
  attachments: RepositoryAttachOrder[] | undefined,
  /** The session's files so far, for the answers to a question. */
  files: readonly TurnFile[] = [],
): PendingControlResponse {
  return {
    ...(attachments === undefined ? {} : { attachments }),
    control: controlIntentOf(result.control),
    answers: result.answers.map((item) => ({
      sequence: item.sequence,
      answer: withoutUnparsedRemember(item.answer, request.capabilities),
      input_hash: item.inputHash,
      // An image that did not announce `answer_surface` has a strict
      // schema that refuses the field along with the whole poll.
      ...(item.answerSurface == null ||
      request.capabilities?.answer_surface !== true
        ? {}
        : { answer_surface: item.answerSurface }),
      ...(files.length === 0 ||
      item.answer.kind !== "question" ||
      request.capabilities?.answer_surface !== true
        ? {}
        : { files: [...files] }),
    })),
    ...(result.cancelled === undefined || result.cancelled.length === 0
      ? {}
      : {
          cancelled: result.cancelled.map((request_id) => ({
            request_id,
            message: CANCELLED_BY_TEAM_CHANGE,
          })),
        }),
  };
}

/** What the engine is told of a request a change of managing team cancelled. */
const CANCELLED_BY_TEAM_CHANGE =
  "The agent's managing team changed, which cancelled this request before anyone answered it";

/**
 * The answer as the polling worker can parse it. A permission answer's
 * `remember` goes only to an image that keeps it bound to its giver
 * (`session_allow_check`): any other would hand the rule to its engine,
 * which then allows every call it covers whoever gave it, or refuse the
 * field with the whole response. It gets the plain allow the person also gave.
 */
function withoutUnparsedRemember(
  answer: PostSessionAnswerRequest,
  capabilities: WorkerCapabilities | undefined,
): PostSessionAnswerRequest {
  if (
    answer.kind !== "permission" ||
    answer.remember === undefined ||
    capabilities?.session_allow_check === true
  ) {
    return answer;
  }
  const { remember: _remember, ...plain } = answer;
  return plain;
}

function reports(request: PendingControlRequest): boolean {
  return (
    (request.settled?.length ?? 0) > 0 ||
    request.delivered !== undefined ||
    request.attached !== undefined
  );
}

/** A pending-control poll as the store takes it. */
export function pendingControlInputOf(
  fence: WorkerFence,
  request: PendingControlRequest,
): PendingControlInput {
  return {
    fence,
    answersAfter: request.answers_after,
    settled: request.settled ?? [],
    ...(request.delivered === undefined
      ? {}
      : { delivered: request.delivered }),
    // Only a worker that announced it is ever sent a boundary stop: an
    // older image's strict schema refuses the kind and the whole poll.
    ...(request.capabilities?.boundary_stop === true
      ? {
          boundaryStop:
            request.boundary_stop_declined === undefined
              ? {}
              : { declined: request.boundary_stop_declined },
        }
      : {}),
  };
}

/** What a worker's `/allow-check` asks of the store. */
export function allowCheckInputOf(
  fence: WorkerFence,
  request: AllowCheckRequest,
  olderWorker: boolean,
): SessionAllowInput {
  return {
    fence,
    grantRequestId: request.request_id,
    turnId: request.turn_id,
    allow: request.allow,
    inputHash: request.input_hash,
    ...(request.folder === undefined ? {} : { folder: request.folder }),
    ...(olderWorker ? { olderWorker: true as const } : {}),
  };
}

/** A control the store handed out, as the worker reads it. */
export function controlIntentOf(
  control: DeliveredControl | null,
): PendingControlResponse["control"] {
  if (control === null) return null;
  return {
    control_id: control.controlId,
    kind: control.kind,
    target_turn_id: control.turnId,
    issued_at: control.issuedAt.toISOString(),
    ...(control.kind === "boundary_stop" ? { reason: control.reason } : {}),
  };
}
