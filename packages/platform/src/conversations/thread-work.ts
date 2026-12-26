import type { AnswerChannelsRead } from "@werft-ai/contracts";
import { type Caller, SessionServiceError } from "../access-control/index.ts";
import type { SessionLinkRecord } from "../surface/ports/session-link-store.ts";
import { RETRYABLE_SESSION_CODES } from "./conversation-tasks.ts";
import type { ThreadOpening, ThreadSessionRouter } from "./thread-sessions.ts";

// Work that comes to a thread with no person behind it carries on the task
// open there, or opens the thread's task when none is: the server chooses,
// never a model.

/** Where the work goes: a new task, or the thread's open one. */
export type ThreadWorkChoice =
  | { kind: "spawn" }
  | { kind: "route"; sessionId: string };

/**
 * The choice from the thread's open link: a link the work's own line opened
 * is a new task's; another's that holds a session takes the work; another's
 * with no session yet is waited for.
 */
export function threadWorkChoice(
  link: SessionLinkRecord,
  sessionId: string | null,
  openerTs: string,
): ThreadWorkChoice | "wait" {
  if (link.openedByTs === openerTs) return { kind: "spawn" };
  const held = link.sessionId ?? sessionId;
  return held === null ? "wait" : { kind: "route", sessionId: held };
}

/** The thread as the work finds it, its own link reserved when none is open. */
export type ThreadWorkTarget =
  | "revoked"
  | "wait"
  | { kind: "route"; sessionId: string }
  | { kind: "spawn"; link: SessionLinkRecord; sessionId: string | null };

/** Reads the thread's open link, takes it when it has none, and chooses. */
export async function threadWorkTarget(
  threads: Pick<ThreadSessionRouter, "route">,
  input: {
    installationId: string;
    surfaceRef: string;
    /** The ts of the work's own line: a link opened by it is the work's. */
    openerTs: string;
    reserveOwnLink(): Promise<SessionLinkRecord>;
  },
): Promise<ThreadWorkTarget> {
  const route = await threads.route(input.installationId, input.surfaceRef);
  if (route === "revoked") return "revoked";
  const link = route.link ?? (await input.reserveOwnLink());
  const choice = threadWorkChoice(link, route.sessionId, input.openerTs);
  if (choice === "wait" || choice.kind === "route") return choice;
  return { kind: "spawn", link, sessionId: route.sessionId };
}

/** What came of carrying the work into its session. */
export type ThreadWorkResult =
  | { kind: "routed"; sessionId: string; turnId: string }
  | { kind: "opened"; sessionId: string }
  | { kind: "retry" }
  | { kind: "refused"; code: string };

/**
 * Adds the work as a turn of the thread's open session, or opens the
 * thread's task on its own link: a link that already holds its session keeps
 * it. Keyed so a pass that stopped part way makes no second turn or session.
 * A refusal that waiting may clear, or another's message opening the link's
 * session first, is tried again; any other takes back the link the work
 * reserved, so no session holds the thread.
 */
export async function continueThreadWork(
  deps: {
    threads: Pick<ThreadSessionRouter, "append" | "open">;
    dropUnopenedLink(link: SessionLinkRecord): Promise<void>;
  },
  caller: Caller,
  target: Exclude<ThreadWorkTarget, "revoked" | "wait">,
  input: {
    idempotencyKey: string;
    message(): Promise<string>;
    /** As `AcceptSessionInput.foundBySearch`, whichever session takes it. */
    foundBySearch?: AnswerChannelsRead;
    opening(): Promise<ThreadOpening>;
  },
): Promise<ThreadWorkResult> {
  const found = input.foundBySearch && { foundBySearch: input.foundBySearch };
  try {
    if (target.kind === "route") {
      const added = await deps.threads.append(caller, target.sessionId, {
        idempotencyKey: input.idempotencyKey,
        body: { message: await input.message(), mode: "enqueue" },
        ...found,
      });
      return {
        kind: "routed",
        sessionId: target.sessionId,
        turnId: added.turn_id,
      };
    }
    return {
      kind: "opened",
      sessionId:
        target.sessionId ??
        (await deps.threads.open(caller, target.link, {
          ...(await input.opening()),
          ...found,
        })),
    };
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    if (RETRYABLE_SESSION_CODES.has(error.code)) return { kind: "retry" };
    if (target.kind === "spawn" && error.code === "IDEMPOTENCY_CONFLICT") {
      return { kind: "retry" };
    }
    if (target.kind === "spawn") await deps.dropUnopenedLink(target.link);
    return { kind: "refused", code: error.code };
  }
}
