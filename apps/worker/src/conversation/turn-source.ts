import {
  type ChannelReadTool,
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
  CONVERSATION_TURN_DECISION_VALUES,
  type CONVERSATION_TURN_REPOSITORY_READ_TOOLS,
  type ConversationDecision,
  type ConversationDecisionToolResponse,
  type ConversationFollowUpToolResponse,
  type ConversationHandoffToolResponse,
  type ConversationReadTool,
  type ConversationReadToolResponse,
  type ConversationRuntimeId,
  type ConversationRuntimeTurn,
  type ConversationScheduledWorkToolResponse,
  type ConversationThreadPart,
  type ConversationToolRefusalRead,
  type ConversationTurnId,
  type ConversationTurnResult,
  type ConversationTurnTake,
  type ConversationWaitToolResponse,
  conversationHeartbeatResponseSchema,
  conversationNextTurnResponseSchema,
  conversationToolRefusalReadSchema,
  conversationTurnResultResponseSchema,
  type SCHEDULED_WORK_TOOL,
  type ScheduledWorkToolArgs,
} from "@werft-ai/contracts";
import type {
  CONVERSATION_WAIT_TOOL,
  ConversationWaitToolArgs,
} from "@werft-ai/contracts/conversation-waits";
import type {
  FOLLOW_UP_TOOL,
  FollowUpToolArgs,
} from "@werft-ai/contracts/follow-ups";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { isTransientStatus, readApiError } from "../gateway-client.ts";
import { messageOf } from "../message-of.ts";

/** A repository read tool the control host serves now, by name. */
export type ConversationRepositoryReadToolName =
  (typeof CONVERSATION_TURN_REPOSITORY_READ_TOOLS)[number];
/** A tool a turn acts with before its decision, by name. */
export type ConversationActingTool =
  | typeof FOLLOW_UP_TOOL
  | typeof CONVERSATION_WAIT_TOOL
  | typeof SCHEDULED_WORK_TOOL;
/**
 * One read call: a read tool takes no argument, but that read_thread may take
 * the part of one post to read; the others take their own.
 */
export type ConversationReadCall =
  | { tool: ConversationReadTool }
  | { tool: "read_thread"; args: ConversationThreadPart }
  | {
      tool: ConversationRepositoryReadToolName | ChannelReadTool;
      args: Record<string, unknown>;
    };

/**
 * Where the runtime's turns come from and their results go. Transport-free,
 * so the loop is the same whatever carries it.
 */
export interface ConversationTurnSource {
  /**
   * The next turn, leased to this runtime; null when none came within the wait.
   * Every call below fails with a `WorkerGatewayRequestError` read by the
   * session worker's table (`isRetryable`): asking again is for the ones it
   * calls retryable.
   */
  next(signal: AbortSignal): Promise<ConversationRuntimeTurn | null>;
  /**
   * Reports a turn this runtime holds. `refused` when the control host no
   * longer takes it (the lease ended, or the turn is another's): final, never
   * retried. Throws when the report did not arrive, which the caller retries.
   */
  report(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    result: ConversationTurnResult,
  ): Promise<"recorded" | "refused">;
  /**
   * One read tool call of a turn this runtime holds. `turn_not_held` when
   * the control host no longer takes the turn's calls. Throws when the
   * answer did not arrive.
   */
  readTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    call: ConversationReadCall,
    signal: AbortSignal,
  ): Promise<
    | ConversationReadToolResponse
    | ConversationToolRefusalRead
    | { outcome: "turn_not_held" }
  >;
  /** One decision tool call, as readTool. */
  decisionTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    decision: ConversationDecision,
    signal: AbortSignal,
  ): Promise<
    | ConversationDecisionToolResponse
    | ConversationToolRefusalRead
    | { outcome: "turn_not_held" }
  >;
  /** One follow-up tool call, as readTool. */
  followUpTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    args: FollowUpToolArgs,
    signal: AbortSignal,
  ): Promise<ConversationFollowUpToolResponse | { outcome: "turn_not_held" }>;
  /** One wait tool call, as readTool. */
  waitTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    args: ConversationWaitToolArgs,
    signal: AbortSignal,
  ): Promise<ConversationWaitToolResponse | { outcome: "turn_not_held" }>;
  /** One scheduled work tool call, as readTool. */
  scheduledWorkTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    args: ScheduledWorkToolArgs,
    signal: AbortSignal,
  ): Promise<
    ConversationScheduledWorkToolResponse | { outcome: "turn_not_held" }
  >;
  /** One call of a tool that hands work on, as readTool. */
  handoffTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    call: { tool: string; args: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<ConversationHandoffToolResponse | { outcome: "turn_not_held" }>;
  /**
   * Tells the control host the leases this runtime holds, which keeps each
   * from ending while the beats come. Returns the turns named that it holds
   * no longer. Throws when the answer did not arrive or was a refusal.
   */
  beat(
    leases: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">[],
    signal: AbortSignal,
  ): Promise<ConversationTurnId[]>;
}

/** What a tool's route answers, as the contract has it. */
type ToolAnswer<Path extends keyof typeof CONVERSATION_RUNTIME_ROUTES> =
  ReturnType<(typeof CONVERSATION_RUNTIME_ROUTES)[Path]["response"]["parse"]>;

/** Only the call this client makes, so a test double need not be a whole fetch. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * The runtime's half of its protocol, over the worker gateway's listener.
 * The runtime's container reaches it through the egress proxy, which fetch
 * reads out of the proxy environment variables. The runtime bearer opens its
 * own routes and the ingest listener for spans of the turn it holds, up to
 * 300 s after that turn ends.
 */
export class HttpConversationTurnSource implements ConversationTurnSource {
  private readonly baseUrl: string;
  private readonly call: FetchLike;

  constructor(
    private readonly options: {
      baseUrl: string;
      token: string;
      runtimeId: ConversationRuntimeId;
      waitMs: number;
      requestTimeoutMs: number;
      /** Told with each poll, so the console can show it. */
      turnsAtOnce?: number;
      fetch?: FetchLike;
    },
  ) {
    this.baseUrl = `${options.baseUrl.replace(/\/$/, "")}/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}`;
    this.call =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async post(
    path: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<Response> {
    try {
      return await this.call(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      // A socket that never answered says nothing about whether the call landed.
      throw new WorkerGatewayRequestError(
        0,
        null,
        `POST ${path} did not reach the control host: ${messageOf(error)}`,
        true,
      );
    }
  }

  async next(signal: AbortSignal): Promise<ConversationRuntimeTurn | null> {
    const response = await this.post(
      "/next-turn",
      {
        runtime_id: this.options.runtimeId,
        wait_ms: this.options.waitMs,
        turns_at_once: this.options.turnsAtOnce,
        // What this runtime can parse and offer: a tool past the first four
        // is handed only to a runtime that names it.
        known_decision_tools: CONVERSATION_TURN_DECISION_VALUES,
        // The turn fields past the first release's this runtime reads: the
        // control host puts none in a turn for a runtime that names none.
        // Named one by one: a field the contract adds is not read here yet.
        takes: [
          "reads_first",
          "repository_read_tools",
          "follow_up_tools",
          "wait_tools",
          "scheduled_work_tools",
          "handoff_tools",
          "channel_read_tools",
          "tasks_read_files",
          "draft_unclear_tasks",
          "reply_calls_asker",
          "tasks_keep_times",
          "instructions_notice",
          "instructions_bytes",
          "hide_ask",
          "beats_at_once",
          "memory_folders",
          "telemetry",
          "engine_telemetry",
        ] satisfies ConversationTurnTake[],
      },
      AbortSignal.any([
        signal,
        AbortSignal.timeout(
          this.options.waitMs + this.options.requestTimeoutMs,
        ),
      ]),
    );
    if (!response.ok) throw await refusal(response);
    return conversationNextTurnResponseSchema.parse(await bodyOf(response))
      .turn;
  }

  async report(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    result: ConversationTurnResult,
  ): Promise<"recorded" | "refused"> {
    const response = await this.post(
      "/turn-result",
      {
        runtime_id: this.options.runtimeId,
        turn_id: turn.turn_id,
        lease_id: turn.lease_id,
        result,
      },
      AbortSignal.timeout(this.options.requestTimeoutMs),
    );
    if (response.ok) {
      conversationTurnResultResponseSchema.parse(await bodyOf(response));
      return "recorded";
    }
    // The control host's own verdict on this report; asking again changes nothing.
    if ([403, 404, 409].includes(response.status)) {
      await response.body?.cancel();
      return "refused";
    }
    throw await refusal(response);
  }

  async readTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    call: ConversationReadCall,
    signal: AbortSignal,
  ) {
    return this.callTool("/read-tool", turn, call, signal);
  }

  async decisionTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    decision: ConversationDecision,
    signal: AbortSignal,
  ) {
    return this.callTool("/decision-tool", turn, { decision }, signal);
  }

  async followUpTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    args: FollowUpToolArgs,
    signal: AbortSignal,
  ): Promise<ConversationFollowUpToolResponse | { outcome: "turn_not_held" }> {
    return this.callTool(
      "/follow-up-tool",
      turn,
      { args, local_until: true },
      signal,
    );
  }

  async waitTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    args: ConversationWaitToolArgs,
    signal: AbortSignal,
  ): Promise<ConversationWaitToolResponse | { outcome: "turn_not_held" }> {
    return this.callTool(
      "/wait-tool",
      turn,
      { args, local_until: true },
      signal,
    );
  }

  async scheduledWorkTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    args: ScheduledWorkToolArgs,
    signal: AbortSignal,
  ): Promise<
    ConversationScheduledWorkToolResponse | { outcome: "turn_not_held" }
  > {
    return this.callTool("/scheduled-work-tool", turn, { args }, signal);
  }

  async handoffTool(
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    call: { tool: string; args: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<ConversationHandoffToolResponse | { outcome: "turn_not_held" }> {
    return this.callTool("/handoff-tool", turn, call, signal);
  }

  private async callTool<
    Path extends
      | "/read-tool"
      | "/decision-tool"
      | "/follow-up-tool"
      | "/wait-tool"
      | "/scheduled-work-tool"
      | "/handoff-tool",
  >(
    path: Path,
    turn: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">,
    call: object,
    signal: AbortSignal,
  ): Promise<
    | ToolAnswer<Path>
    | ConversationToolRefusalRead
    | { outcome: "turn_not_held" }
  > {
    const response = await this.post(
      path,
      {
        runtime_id: this.options.runtimeId,
        turn_id: turn.turn_id,
        lease_id: turn.lease_id,
        ...call,
      },
      AbortSignal.any([
        signal,
        AbortSignal.timeout(this.options.requestTimeoutMs),
      ]),
    );
    if (response.ok) {
      const body = await bodyOf(response);
      const answer = CONVERSATION_RUNTIME_ROUTES[path].response.safeParse(body);
      if (answer.success) return answer.data as ToolAnswer<Path>;
      const refused = conversationToolRefusalReadSchema.safeParse(body);
      if (refused.success) return refused.data;
      throw answer.error;
    }
    if ([403, 404, 409].includes(response.status)) {
      await response.body?.cancel();
      return { outcome: "turn_not_held" };
    }
    throw await refusal(response);
  }

  async beat(
    leases: Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">[],
    signal: AbortSignal,
  ): Promise<ConversationTurnId[]> {
    const response = await this.post(
      "/heartbeat",
      {
        runtime_id: this.options.runtimeId,
        leases: leases.map(({ turn_id, lease_id }) => ({ turn_id, lease_id })),
      },
      signal,
    );
    if (!response.ok) throw await refusal(response);
    // The api ships first, so a field it adds to this answer is not a missed beat.
    return conversationHeartbeatResponseSchema
      .strip()
      .parse(await bodyOf(response)).lost;
  }

  /** Gives the bearer up once every turn is reported; the caller ends after. */
  async leave(): Promise<void> {
    const response = await this.post(
      "/leave",
      { runtime_id: this.options.runtimeId },
      AbortSignal.timeout(this.options.requestTimeoutMs),
    );
    if (!response.ok) throw await refusal(response);
    await response.body?.cancel();
  }
}

/** The parser's own error would name a word of the body. */
export function bodyOf(response: Response): Promise<unknown> {
  return response.json().catch((error: unknown) => {
    if (!(error instanceof SyntaxError)) throw error;
    throw new SyntaxError("The control host's answer is not JSON");
  });
}

/**
 * The status and the API's error code; never the body, which may quote a
 * request. Retryable as the session worker's gateway client reads it: the
 * server's own word when its error body came, else only 429 and 5xx.
 */
export async function refusal(
  response: Response,
): Promise<WorkerGatewayRequestError> {
  const { status } = response;
  const error = readApiError(status, await response.json().catch(() => null));
  return new WorkerGatewayRequestError(
    status,
    error?.code ?? null,
    `The control host answered ${status}${error ? ` ${error.code}` : ""}`,
    error?.retryable ?? isTransientStatus(status),
    error?.details,
  );
}
