import {
  type MutationFunctionContext,
  type QueryClient,
  type QueryKey,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  ApiError,
  type SessionEventFrame as ClientEventFrame,
  type components,
  isApiError,
  type StreamState,
  subscribeSessionEvents,
  unwrap,
} from "@werft-ai/client";
import {
  eventToolCall,
  eventToolResult,
  type ListAnswerablePendingRequestsResponse,
  type ListPendingRequestsResponse,
  type ListSessionsResponse,
  type PostSessionAnswerResponse,
  type PostSessionMessageResponse,
  type ReceiptAcceptedResponse,
  type RecoveryDecisionResponse,
  type RestartSessionResponse,
  type ResumeSessionResponse,
  type SessionDetail,
  type SessionEgressDenial,
  type SessionEventPayload,
  type TerminateSessionResponse,
} from "@werft-ai/contracts";
import type { RearmSessionWaitResponse } from "@werft-ai/contracts/watches-api";
import {
  agentQuery,
  agentSessionListsFilter,
  answerablePendingRequestsQuery,
  answerListKeys,
  pendingRequestsQuery,
  scopedKey,
  sessionCheckpointsQuery,
  sessionEgressDenialsQuery,
  sessionHandoffsQuery,
  sessionLaunchRecordsQuery,
  sessionPushesQuery,
  sessionQuery,
  sessionRestartsQuery,
  sessionShareQuery,
  sessionsQuery,
  sessionTurnsQuery,
  sessionUsageQuery,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  answerKey,
  dropEndedFrame,
  lastConsoleFrame,
} from "./console-stream.ts";
import { useWerft } from "./provider.tsx";
import { NO_WORK_STEPS, workStepsAfter } from "./work-steps.ts";

/*
 * The session screens' data: what to fetch and when, and nothing about how it
 * looks.
 */

/**
 * The most events the session screen keeps; older ones drop off so a long
 * session does not grow the page without bound.
 */
export const EVENT_WINDOW = 200;

export function useSessions() {
  const { client } = useWerft();
  return useInfiniteQuery(sessionsQuery(client));
}

/**
 * Whether the viewer can open the agent's page: the read succeeds. A deleted
 * agent (404) or one the viewer may not read (403) leaves it unanswered, and
 * so does a read still in flight.
 */
export function useAgentOpenable(id: string | undefined): boolean {
  const { client } = useWerft();
  return useQuery({
    ...agentQuery(client, id ?? ""),
    enabled: id !== undefined,
  }).isSuccess;
}

export function useSession(id: string) {
  const { client } = useWerft();
  return useQuery(sessionQuery(client, id));
}

export function useSessionUsage(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({ ...sessionUsageQuery(client, id), enabled });
}

export function useSessionShare(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({ ...sessionShareQuery(client, id), enabled });
}

export function usePendingRequests(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({ ...pendingRequestsQuery(client, id), enabled });
}

export function useSessionTurns(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({
    ...sessionTurnsQuery(client, id),
    enabled,
    // No event says that a file handed over is there to download.
    refetchInterval: ({ state }) =>
      state.data?.items.some((turn) =>
        turn.sent_files?.some((file) => file.state === "preparing"),
      )
        ? PREPARING_REFETCH_MS
        : false,
  });
}

const PREPARING_REFETCH_MS = 2_000;

/** Where the session was started over; none to a host with an API key. */
export function useSessionRestarts(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({ ...sessionRestartsQuery(client, id), enabled });
}

/** The work it was handed and handed on; none to a host with an API key. */
export function useSessionHandoffs(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({ ...sessionHandoffsQuery(client, id), enabled });
}

export function useSessionCheckpoints(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useInfiniteQuery({ ...sessionCheckpointsQuery(client, id), enabled });
}

export function useSessionLaunchRecords(id: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({ ...sessionLaunchRecordsQuery(client, id), enabled });
}

/**
 * The destinations the egress proxy refused the session. A viewer who is not
 * the agent's or the workspace's owner is refused the read and sees none.
 */
export function useSessionEgressDenials(id: string, enabled: boolean) {
  const { client } = useWerft();
  return (
    useQuery({ ...sessionEgressDenialsQuery(client, id), enabled }).data
      ?.items ?? NO_DENIALS
  );
}

const NO_DENIALS: readonly SessionEgressDenial[] = [];

// One key per mutate call, kept across its retries: under a new key the
// server would run a command it already took a second time. React Query
// hands onMutate and every attempt of one call the same context object, and
// each call its own, so the key hangs off that rather than the variables
// two calls may share.
const idempotencyKeys = new WeakMap<MutationFunctionContext, string>();

const newCommand = (_: unknown, context: MutationFunctionContext) => {
  idempotencyKeys.set(context, crypto.randomUUID());
};

const commandParams = (id: string, context: MutationFunctionContext) => ({
  path: { id },
  header: {
    "Idempotency-Key": idempotencyKeys.get(context) ?? crypto.randomUUID(),
  },
});

/** A part of a session's server state that an event or a command can make stale. */
type SessionPart =
  | "list"
  | "detail"
  | "pending"
  | "usage"
  | "turns"
  | "restarts"
  | "handoffs"
  | "github"
  | "denials";

function refreshSession(
  queryClient: QueryClient,
  client: ApiClient,
  id: string,
  parts: Iterable<SessionPart>,
) {
  for (const part of parts) {
    // The list's and the detail's keys prefix the others', so those two
    // match exactly.
    switch (part) {
      case "list":
        void queryClient.invalidateQueries({
          ...sessionsQuery(client),
          exact: true,
        });
        void queryClient.invalidateQueries({
          ...waitingSessionsQuery(client),
          exact: true,
        });
        void queryClient.invalidateQueries(agentSessionListsFilter(client));
        break;
      case "detail":
        void queryClient.invalidateQueries({
          ...sessionQuery(client, id),
          exact: true,
        });
        break;
      case "pending":
        void queryClient.invalidateQueries(pendingRequestsQuery(client, id));
        break;
      case "usage":
        void queryClient.invalidateQueries(sessionUsageQuery(client, id));
        break;
      case "turns":
        void queryClient.invalidateQueries(sessionTurnsQuery(client, id));
        break;
      case "restarts":
        void queryClient.invalidateQueries(sessionRestartsQuery(client, id));
        break;
      case "handoffs":
        void queryClient.invalidateQueries(sessionHandoffsQuery(client, id));
        break;
      case "github":
        void queryClient.invalidateQueries(sessionPushesQuery(client, id));
        break;
      case "denials":
        void queryClient.invalidateQueries(
          sessionEgressDenialsQuery(client, id),
        );
        break;
    }
  }
}

// Request bodies as the wire takes them; the contracts' inferred types allow
// an explicit undefined the client's types refuse.
type Body = components["schemas"];

// Each mutation but an answer refreshes the cache only once the server took
// the command; a refused one leaves every query as it was and hands the
// caller the error.

type PendingItem = ListPendingRequestsResponse["items"][number];
type AnswerableItem = ListAnswerablePendingRequestsResponse["items"][number];
type WaitingItem = ListSessionsResponse["items"][number];

/** An item an answer took out of a list, and where it stood. */
interface Taken<T> {
  readonly item: T;
  readonly index: number;
  /** What the list held once the item was out. */
  readonly left: readonly T[];
  readonly writtenAt: number | undefined;
}

/** What an answer took out of the cache as it went. */
interface AnswerTaken {
  readonly pending: Taken<PendingItem> | undefined;
  readonly answerable: Taken<AnswerableItem> | undefined;
  readonly waiting: Taken<WaitingItem> | undefined;
  /** The count of the session's last console frame when the answer went. */
  readonly frameSeq: number | undefined;
}

function takeOut<T>(
  queryClient: QueryClient,
  key: QueryKey,
  match: (item: T) => boolean,
): Taken<T> | undefined {
  const list = queryClient.getQueryData<{ items: T[] }>(key);
  const index = list?.items.findIndex(match) ?? -1;
  if (list === undefined || index < 0) return undefined;
  const left = list.items.filter((_, at) => at !== index);
  queryClient.setQueryData(key, { ...list, items: left });
  return {
    item: list.items[index] as T,
    index,
    left,
    writtenAt: queryClient.getQueryState(key)?.dataUpdatedAt,
  };
}

/** Puts a taken item back where it stood, unless the list holds it again. */
function putBack<T>(
  queryClient: QueryClient,
  key: QueryKey,
  taken: Taken<T> | undefined,
  match: (item: T) => boolean,
) {
  const list = queryClient.getQueryData<{ items: T[] }>(key);
  if (taken === undefined || list === undefined || list.items.some(match)) {
    return;
  }
  const items = [...list.items];
  items.splice(Math.min(taken.index, items.length), 0, taken.item);
  queryClient.setQueryData(key, { ...list, items });
}

const isRequest =
  (id: string, requestId: string) =>
  (item: AnswerableItem): boolean =>
    item.session_id === id && item.request.request_id === requestId;

/**
 * Takes the answered request out of the lists that show it, and its session
 * out of the waiting list (the badge) when it was the session's last.
 */
async function takeAnswered(
  queryClient: QueryClient,
  client: ApiClient,
  id: string,
  requestId: string,
): Promise<AnswerTaken> {
  const keys = answerListKeys(client, id);
  const ownList = { ...pendingRequestsQuery(client, id), exact: true };
  // A read on its way would put the request back.
  await Promise.all(
    [
      ownList,
      answerablePendingRequestsQuery(client),
      waitingSessionsQuery(client),
    ].map((list) => queryClient.cancelQueries({ ...list, exact: true })),
  );
  const pending = takeOut<PendingItem>(
    queryClient,
    keys.pending,
    (request) => request.request_id === requestId,
  );
  const answerable = takeOut(
    queryClient,
    keys.answerable,
    isRequest(id, requestId),
  );
  // The list the page reads says whether another request keeps the session
  // waiting: the session's own while something reads it, else the
  // workspace's that an answer from Home came from, beside which an unread
  // copy of the session's own may be old.
  const ownRead =
    queryClient.getQueryCache().find(ownList)?.isActive() ?? false;
  const last =
    answerable !== undefined && !ownRead
      ? !answerable.left.some((item) => item.session_id === id)
      : pending?.left.length === 0;
  return {
    pending,
    answerable,
    frameSeq: lastConsoleFrame(queryClient, client, id)?.seq,
    waiting: last
      ? takeOut<WaitingItem>(
          queryClient,
          keys.waiting,
          (session) => session.id === id,
        )
      : undefined,
  };
}

/**
 * How long an answer may go without a reply. Past it the answer counts as
 * failed: its card comes back and the reads say whether it went. It is not
 * sent again.
 */
export const ANSWER_WAIT_MS = 30_000;

/** The sessions an answer from this page is still on its way for. */
export function useAnswering(): ReadonlySet<string> {
  const { client } = useWerft();
  return new Set(
    useMutationState({
      filters: { mutationKey: scopedKey(client, "answer"), status: "pending" },
      select: (mutation) => String(mutation.options.mutationKey?.[2]),
    }),
  );
}

/**
 * Answers one of the session's pending permission or question requests. The
 * request leaves the cache as it goes; a refusal puts back what was there,
 * and either way the reads then say what the server holds.
 */
export function useAnswer(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    PostSessionAnswerResponse,
    ApiError,
    Body["PostSessionAnswerRequest"],
    AnswerTaken
  >({
    mutationKey: answerKey(client, id),
    onMutate: (body, context) => {
      newCommand(body, context);
      return takeAnswered(queryClient, client, id, body.request_id);
    },
    mutationFn: async (body, context) => {
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(), ANSWER_WAIT_MS);
      try {
        return await Promise.race([
          unwrap(
            client.POST("/v1/sessions/{id}/answers", {
              params: commandParams(id, context),
              body,
              signal: late.signal,
            }),
          ) as Promise<PostSessionAnswerResponse>,
          // A fetch that does not heed the signal still lets go here.
          new Promise<never>((_, reject) =>
            late.signal.addEventListener("abort", () =>
              reject(
                new ApiError(0, "NETWORK_ERROR", "The answer got no reply."),
              ),
            ),
          ),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    onError: (_error, body, taken) => {
      const keys = answerListKeys(client, id);
      // A frame about the session since the answer went says whether the
      // request closed meanwhile, as when the answer took despite the error,
      // and whether the session still waits.
      const last = lastConsoleFrame(queryClient, client, id);
      const frame =
        last === undefined || last.seq === taken?.frameSeq
          ? undefined
          : last.change;
      if (frame?.open_request_ids.includes(body.request_id) === false) {
        if (frame.status !== "needs_input") return;
        return putBack<WaitingItem>(
          queryClient,
          keys.waiting,
          taken?.waiting,
          (session) => session.id === id,
        );
      }
      // A read of the session's own list since the answer went says what the
      // server holds. The shared lists are written by other sessions' answers
      // and frames too, so there only the item itself tells.
      if (
        taken?.pending !== undefined &&
        queryClient.getQueryState(keys.pending)?.dataUpdatedAt ===
          taken.pending.writtenAt
      ) {
        putBack<PendingItem>(
          queryClient,
          keys.pending,
          taken.pending,
          (request) => request.request_id === body.request_id,
        );
      }
      putBack(
        queryClient,
        keys.answerable,
        taken?.answerable,
        isRequest(id, body.request_id),
      );
      putBack<WaitingItem>(
        queryClient,
        keys.waiting,
        taken?.waiting,
        (session) => session.id === id,
      );
    },
    // Someone else may have answered first, or the request lapsed.
    onSettled: () => {
      refreshSession(queryClient, client, id, ["detail", "pending"]);
      // This answer still counts as pending until its callbacks are done.
      dropEndedFrame(queryClient, client, id, 1);
      // A read of the shared lists would bring back what another answer still
      // on its way took out; the last answer to settle reads them.
      const answers = { mutationKey: scopedKey(client, "answer") };
      if (queryClient.isMutating(answers) > 1) return;
      for (const query of [
        waitingSessionsQuery(client),
        answerablePendingRequestsQuery(client),
      ]) {
        void queryClient.invalidateQueries({ ...query, exact: true });
      }
    },
  });
}

/**
 * Reads again, once, each of the session's shown reads that failed: a
 * reconnected stream or a changed status says the server answers again. One
 * that fails again keeps its error, and a read already going is joined.
 */
function retryFailedReads(
  queryClient: QueryClient,
  client: ApiClient,
  id: string,
) {
  // The detail's key prefixes every other read of the session.
  void queryClient.refetchQueries(
    {
      ...sessionQuery(client, id),
      type: "active",
      predicate: (query) => query.state.status === "error",
    },
    { cancelRefetch: false },
  );
}

/** Reads the session's failed reads again when its status changes. */
export function useRetryFailedReadsOnStatus(
  id: string,
  status: string | undefined,
) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const seen = useRef(status);
  useEffect(() => {
    if (seen.current === status) return;
    seen.current = status;
    retryFailedReads(queryClient, client, id);
  }, [queryClient, client, id, status]);
}

const RECHECK_MS = 1_000;

/**
 * Reads the session and its turns again while they disagree, until they
 * agree: a read can come back before the other catches up. A read still in
 * flight is left to finish rather than cancelled by the next.
 */
export function useRecheckSessionReads(
  id: string,
  disagree: boolean,
  lastEventAt: string | null | undefined,
) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  // A turn can start and end between two session reads with nothing else
  // to tell, but the session's newest event moves on with it.
  const seen = useRef(lastEventAt);
  useEffect(() => {
    if (seen.current === lastEventAt) return;
    const first = seen.current === undefined;
    seen.current = lastEventAt;
    if (first) return;
    const turns = sessionTurnsQuery(client, id);
    // A turns read already in flight may have started before the event:
    // join it rather than restart it, so a slow read is not restarted by
    // every event before it lands, then read once more after it does.
    const inFlight = queryClient.isFetching(turns) > 0;
    const options = { cancelRefetch: false };
    void queryClient
      .invalidateQueries(turns, options)
      .then(() =>
        inFlight ? queryClient.invalidateQueries(turns, options) : undefined,
      );
  }, [queryClient, client, id, lastEventAt]);
  useEffect(() => {
    if (!disagree) return;
    const recheck = () => {
      for (const filter of [
        { ...sessionQuery(client, id), exact: true },
        sessionTurnsQuery(client, id),
      ])
        void queryClient.invalidateQueries(filter, { cancelRefetch: false });
    };
    recheck();
    const timer = setInterval(recheck, RECHECK_MS);
    return () => clearInterval(timer);
  }, [queryClient, client, id, disagree]);
}

/** Queues a message as the session's next turn. */
export function useSendMessage(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    PostSessionMessageResponse,
    ApiError,
    Omit<Body["PostSessionMessageRequest"], "mode">
  >({
    onMutate: newCommand,
    mutationFn: (body, context) =>
      unwrap(
        client.POST("/v1/sessions/{id}/messages", {
          params: commandParams(id, context),
          body: { ...body, mode: "enqueue" },
        }),
      ) as Promise<PostSessionMessageResponse>,
    // The chat draws the message from the turns: no event announces a turn
    // until a worker starts it, which may be minutes away.
    onSuccess: () =>
      refreshSession(queryClient, client, id, ["list", "detail", "turns"]),
  });
}

/**
 * Goes on from a turn its worker's lost lease cut off: one new turn with that
 * turn's input, however often it is asked for.
 */
export function useContinueTurn(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    PostSessionMessageResponse,
    ApiError,
    { readonly turnId: string }
  >({
    onMutate: newCommand,
    mutationFn: ({ turnId }, context) => {
      const params = commandParams(id, context);
      return unwrap(
        client.POST("/v1/sessions/{id}/turns/{turn_id}/continue", {
          params: { ...params, path: { id, turn_id: turnId } },
        }),
      ) as Promise<PostSessionMessageResponse>;
    },
    onSuccess: () =>
      refreshSession(queryClient, client, id, ["list", "detail", "turns"]),
  });
}

/**
 * Renames the session. The detail shows the new title at once and goes back
 * to the one it had when the server refuses.
 */
export function useRenameSession(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const detail = { ...sessionQuery(client, id), exact: true };
  return useMutation<
    unknown,
    ApiError,
    Body["UpdateSessionRequest"],
    { readonly before: SessionDetail["title"] | undefined }
  >({
    onMutate: async ({ title }) => {
      await queryClient.cancelQueries(detail);
      const before =
        queryClient.getQueriesData<SessionDetail>(detail)[0]?.[1]?.title;
      queryClient.setQueriesData<SessionDetail>(detail, (shown) =>
        shown ? { ...shown, title } : shown,
      );
      return { before };
    },
    mutationFn: (body) =>
      unwrap(
        client.PATCH("/v1/sessions/{id}", { params: { path: { id } }, body }),
      ),
    // Only the title goes back: the stream may have moved the rest meanwhile.
    onError: (_error, _body, context) =>
      queryClient.setQueriesData<SessionDetail>(detail, (shown) =>
        shown && context?.before !== undefined
          ? { ...shown, title: context.before }
          : shown,
      ),
    onSettled: () =>
      refreshSession(queryClient, client, id, ["list", "detail"]),
  });
}

export type SessionControl =
  | {
      readonly action: "interrupt";
      readonly body: Body["InterruptSessionRequest"];
    }
  | { readonly action: "pause"; readonly body: Body["PauseSessionRequest"] }
  | {
      readonly action: "terminate";
      readonly body: Body["TerminateSessionRequest"];
    }
  | { readonly action: "resume"; readonly body: Body["ResumeSessionRequest"] }
  // A new context on the same session. `discardUnsaved`: whoever asks was told
  // that work which is not saved goes with it.
  | { readonly action: "restart"; readonly discardUnsaved?: boolean };

/**
 * Interrupts a running turn, or pauses, terminates, resumes or restarts the
 * session.
 */
export function useSessionControl(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    | ReceiptAcceptedResponse
    | ResumeSessionResponse
    | TerminateSessionResponse
    | RestartSessionResponse,
    ApiError,
    SessionControl
  >({
    onMutate: newCommand,
    mutationFn: (command, context) => {
      const params = commandParams(id, context);
      switch (command.action) {
        case "interrupt":
          return unwrap(
            client.POST("/v1/sessions/{id}/interrupt", {
              params,
              body: command.body,
            }),
          ) as Promise<ReceiptAcceptedResponse>;
        case "pause":
          return unwrap(
            client.POST("/v1/sessions/{id}/pause", {
              params,
              body: command.body,
            }),
          ) as Promise<ReceiptAcceptedResponse>;
        case "terminate":
          return unwrap(
            client.POST("/v1/sessions/{id}/terminate", {
              params,
              body: command.body,
            }),
          ) as Promise<TerminateSessionResponse>;
        case "resume":
          return unwrap(
            client.POST("/v1/sessions/{id}/resume", {
              params,
              body: command.body,
            }),
          ) as Promise<ResumeSessionResponse>;
        case "restart":
          return unwrap(
            client.POST("/v1/sessions/{id}/restart", {
              params: command.discardUnsaved
                ? { ...params, query: { discard_unsaved: "true" } }
                : params,
            }),
          ) as Promise<RestartSessionResponse>;
      }
    },
    // A terminate closes the open requests too, and so does a restart; a
    // restart cancels the queued turns as well.
    onSuccess: () =>
      refreshSession(queryClient, client, id, [
        "list",
        "detail",
        "pending",
        "turns",
      ]),
  });
}

/** Waits again for one thing a restart of the session ended. */
export function useRearmSessionWait(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    RearmSessionWaitResponse,
    ApiError,
    Body["RearmSessionWaitRequest"]
  >({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/sessions/{id}/rearm", {
          params: { path: { id } },
          body,
        }),
      ) as Promise<RearmSessionWaitResponse>,
    onSuccess: () => refreshSession(queryClient, client, id, ["restarts"]),
  });
}

/**
 * Ends the sessions that do the work this session handed on, and this one
 * goes on. Each is ended as it stands when read: one that moved meanwhile is
 * refused, as from its own page.
 */
export function useStopHandoffs(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<void, ApiError, readonly string[]>({
    onMutate: newCommand,
    mutationFn: async (receivers, context) => {
      const key = commandParams(id, context).header["Idempotency-Key"];
      for (const receiver of receivers) {
        const session = (await unwrap(
          client.GET("/v1/sessions/{id}", {
            params: { path: { id: receiver } },
          }),
        )) as SessionDetail;
        if (session.admission_state === "closed") continue;
        await unwrap(
          client.POST("/v1/sessions/{id}/terminate", {
            params: {
              path: { id: receiver },
              header: { "Idempotency-Key": `${key}:${receiver}` },
            },
            body: {
              expected_revision: session.revision,
              expected_admission_state: session.admission_state,
            },
          }),
        );
      }
    },
    onSettled: () =>
      refreshSession(queryClient, client, id, ["list", "handoffs"]),
  });
}

/**
 * An owner's stop of any session in the workspace, with the reason they
 * give: its requester can no longer resume it.
 */
export function useAdminTerminateSession(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    TerminateSessionResponse,
    ApiError,
    { readonly revision: number; readonly justification: string }
  >({
    onMutate: newCommand,
    mutationFn: ({ revision, justification }, context) =>
      unwrap(
        client.POST("/v1/workspace/sessions/{id}/terminate", {
          params: commandParams(id, context),
          body: { expected_revision: revision, justification },
        }),
      ) as Promise<TerminateSessionResponse>,
    onSuccess: () =>
      refreshSession(queryClient, client, id, [
        "list",
        "detail",
        "pending",
        "turns",
      ]),
  });
}

/** A recovery decision the web offers whoever may write to the session. */
export type RecoveryChoice =
  | {
      readonly decision: "abandon";
      readonly turnId: string;
      readonly revision: number;
    }
  | { readonly decision: "start_fresh"; readonly revision: number }
  | { readonly decision: "retry_restore"; readonly revision: number };

// The audit record's reason; nobody types one on the web.
const WEB_RECOVERY_REASON = "Decided from the web console";

// The resume that follows an abandon is a command of its own.
const resumeKeys = new WeakMap<MutationFunctionContext, string>();

/**
 * Gives up the unknown turn and resumes the session, or starts it fresh. An
 * abandon leaves the session stopped: the resume is sent on the revision the
 * abandon made, read back, and may still be refused, which the error says.
 */
export function useRecoveryDecision(id: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    RecoveryDecisionResponse | ResumeSessionResponse,
    ApiError,
    RecoveryChoice
  >({
    onMutate: (choice, context) => {
      newCommand(choice, context);
      resumeKeys.set(context, crypto.randomUUID());
    },
    mutationFn: async (choice, context) => {
      const params = commandParams(id, context);
      const reason = WEB_RECOVERY_REASON;
      if (choice.decision === "retry_restore") {
        return (await unwrap(
          client.POST("/v1/sessions/{id}/recovery-decisions", {
            params,
            body: {
              decision: "retry_restore",
              expected_revision: choice.revision,
              reason,
            },
          }),
        )) as RecoveryDecisionResponse;
      }
      if (choice.decision === "start_fresh") {
        return (await unwrap(
          client.POST("/v1/sessions/{id}/recovery-decisions", {
            params,
            body: {
              decision: "start_fresh",
              expected_revision: choice.revision,
              reason,
            },
          }),
        )) as RecoveryDecisionResponse;
      }
      await unwrap(
        client.POST("/v1/sessions/{id}/recovery-decisions", {
          params,
          body: {
            decision: "abandon",
            expected_revision: choice.revision,
            target_turn_id: choice.turnId,
            reason,
          },
        }),
      );
      const stopped = await unwrap(
        client.GET("/v1/sessions/{id}", { params: { path: { id } } }),
      );
      // Someone else moved the session after this abandon (a stop, another
      // decision): resuming on their revision would undo what they did.
      if (
        stopped.revision !== choice.revision + 1 ||
        stopped.admission_state !== "stopped"
      ) {
        throw new ApiError(
          409,
          "REVISION_CONFLICT",
          "The session changed after the abandon; not resuming",
        );
      }
      return (await unwrap(
        client.POST("/v1/sessions/{id}/resume", {
          params: {
            path: { id },
            header: {
              "Idempotency-Key": resumeKeys.get(context) ?? crypto.randomUUID(),
            },
          },
          body: { expected_revision: stopped.revision },
        }),
      )) as ResumeSessionResponse;
    },
    // A refused resume still follows an abandon that took effect.
    onSettled: () =>
      refreshSession(queryClient, client, id, [
        "list",
        "detail",
        "turns",
        "pending",
      ]),
  });
}

/**
 * What each event kind can make stale. Message and tool events only add to
 * the stream itself, so they refetch nothing.
 */
const EVENT_STALES: Partial<
  Record<SessionEventPayload["event"], readonly SessionPart[]>
> = {
  question: ["detail", "pending"],
  status: [
    "list",
    "detail",
    "pending",
    "usage",
    "turns",
    "restarts",
    "handoffs",
    "github",
    "denials",
  ],
  // No event tells of a refused connection. Each read of them is kept in the
  // audit log, so a turn's end reads them again, not each tool's result.
  result: ["detail", "usage", "github", "denials"],
  error: ["detail", "denials"],
};

export type EventStreamState = StreamState;

/**
 * `resting`: the server let this tab's stream rest for the person's busier
 * ones; `resuming`: the tab was seen again and the stream is reopening after
 * its last event.
 */
export type EventStreamRest = "awake" | "resting" | "resuming";

/** One event as the client delivers it, a tool result's call named. */
export interface SessionEventFrame extends ClientEventFrame {
  /** A tool result's call, named when the result arrived. */
  readonly toolName?: string;
}

// Tool results wait for their call's name; calls whose result never comes
// are dropped oldest first past this many.
const PENDING_CALLS_MAX = EVENT_WINDOW;

function toolCalls(payload: SessionEventPayload) {
  if (payload.event !== "tool_use" && payload.event !== "assistant") return [];
  const call = eventToolCall(payload.data);
  return call === null ? [] : [[call.id, call.name] as const];
}

/**
 * The tool_use id a call, its result or a request holding it back carries,
 * for drawing them in one row. An event with several calls has none: one
 * result would end them all.
 */
export function eventToolCallId(
  payload: SessionEventPayload,
): string | undefined {
  if (payload.event === "question") return payload.data.tool_use_id;
  if (payload.event !== "tool_result") {
    const calls = toolCalls(payload);
    return calls.length === 1 ? calls[0]?.[0] : undefined;
  }
  return eventToolResult(payload.data)?.tool_call_id;
}

/** Where a stream picked up again by hand resumes, per session. */
interface Resume {
  readonly id: string;
  readonly generation: number;
  last: string | undefined;
  readonly callNames: Map<string, string>;
  /** Recent ids shown: a reconnect by hand starts a subscription that has not seen them. */
  readonly shown: Set<string>;
}

/**
 * The session's event stream, replayed from the start. The client resumes
 * with Last-Event-ID after a dropped connection and delivers each event once;
 * `failedAttempts` counts the reconnects in a row that did not open. A
 * refusal (the share taken back, the login gone, a decision that kept
 * failing) closes it, and `reconnect` opens it again after the last event
 * shown. An event that changes the session's state refreshes the queries it
 * makes stale, and each open reads again the session's reads that failed.
 */
export function useSessionEvents(id: string, enabled: boolean) {
  const { client, onUnauthorized, eventRetry } = useWerft();
  const queryClient = useQueryClient();
  const [events, setEvents] = useState<readonly SessionEventFrame[]>([]);
  // Read as each event comes: the one that wrote a line may be out of the
  // window long before the work is done.
  const [workSteps, setWorkSteps] = useState(NO_WORK_STEPS);
  const [state, setState] = useState<EventStreamState>("connecting");
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [rest, setRest] = useState<EventStreamRest>("awake");
  const resume = useRef<Resume | undefined>(undefined);
  const reconnect = useCallback(() => setGeneration((n) => n + 1), []);
  // For the screen to call once its tab is seen again, and not sooner: back
  // at once, the stream would put another of the person's to rest, and that
  // one this one again.
  const wake = useCallback(() => {
    setRest("resuming");
    reconnect();
  }, [reconnect]);

  useEffect(() => {
    if (!enabled) return;
    const previous = resume.current;
    // Only a reconnect asked for by hand keeps what is shown; anything else
    // (another session, another client) replays from the start.
    const byHand =
      previous !== undefined &&
      previous.id === id &&
      previous.generation !== generation;
    const here: Resume = byHand
      ? { ...previous, generation }
      : {
          id,
          generation,
          last: undefined,
          callNames: new Map(),
          shown: new Set(),
        };
    resume.current = here;
    if (!byHand) {
      setEvents([]);
      setWorkSteps(NO_WORK_STEPS);
      setRest("awake");
    }
    setState("connecting");
    setFailedAttempts(0);
    const stop = new AbortController();
    // The subscription ends after a rest; the screen keeps what it showed.
    let resting = false;
    const { callNames, shown } = here;
    // The replay on connect and a busy turn deliver events in bursts, every
    // frame of a read in one go; a burst refetches each stale query once.
    const stale = new Set<SessionPart>();
    let flush: ReturnType<typeof setTimeout> | undefined;
    void subscribeSessionEvents(client, id, {
      signal: stop.signal,
      ...(here.last === undefined ? {} : { lastEventId: here.last }),
      onEvent: (frame) => {
        if (shown.has(frame.id)) return;
        shown.add(frame.id);
        if (shown.size > EVENT_WINDOW)
          shown.delete(shown.values().next().value as string);
        here.last = frame.id;
        const { payload } = frame;
        for (const part of EVENT_STALES[payload.event] ?? []) stale.add(part);
        // The detail names the settings the session runs.
        if (
          payload.event === "system" &&
          (payload.data.subtype === "workspace_limit_mode" ||
            payload.data.subtype === "agent_settings_changed")
        )
          stale.add("detail");
        if (stale.size > 0 && flush === undefined) {
          flush = setTimeout(() => {
            flush = undefined;
            refreshSession(queryClient, client, id, stale);
            stale.clear();
          }, 0);
        }
        for (const [callId, name] of toolCalls(payload)) {
          callNames.set(callId, name);
          if (callNames.size > PENDING_CALLS_MAX) {
            callNames.delete(callNames.keys().next().value as string);
          }
        }
        const callId =
          payload.event === "tool_result"
            ? eventToolCallId(payload)
            : undefined;
        const toolName =
          callId === undefined ? undefined : callNames.get(callId);
        if (callId !== undefined) callNames.delete(callId);
        const event: SessionEventFrame =
          toolName === undefined ? frame : { ...frame, toolName };
        setEvents((current) => [...current, event].slice(-EVENT_WINDOW));
        setWorkSteps((read) => workStepsAfter(read, frame));
      },
      // The old subscription closes after the next one started.
      onState: (next) => {
        if (stop.signal.aborted || resting) return;
        setState(next);
        if (next !== "open") return;
        setRest("awake");
        setFailedAttempts(0);
        retryFailedReads(queryClient, client, id);
      },
      onRetry: (failed) => {
        if (!stop.signal.aborted) setFailedAttempts(failed);
      },
      onRested: () => {
        if (stop.signal.aborted) return;
        resting = true;
        setRest("resting");
      },
      onError: (error) => {
        if (isApiError(error, "UNAUTHORIZED")) onUnauthorized?.();
      },
      ...(eventRetry ? { retry: eventRetry } : {}),
    });
    return () => {
      stop.abort();
      clearTimeout(flush);
    };
  }, [
    client,
    queryClient,
    onUnauthorized,
    eventRetry,
    id,
    enabled,
    generation,
  ]);

  return {
    events,
    workSteps: workSteps.steps,
    state,
    failedAttempts,
    reconnect,
    rest,
    wake,
  };
}
