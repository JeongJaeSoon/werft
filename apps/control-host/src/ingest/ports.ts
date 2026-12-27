// Ports the telemetry ingest listener owns. Adapters (Postgres, the OTLP SDK,
// the logger) implement them elsewhere, so this module has no storage or SDK
// import and can move into its own process later.

import type {
  ApiErrorCode,
  ConversationId,
  ConversationRuntimeId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  MonitoringSignal,
} from "@werft-ai/contracts";
import type {
  IngestSpan,
  LogRecord,
  OtlpLog,
  OtlpMetric,
  OtlpResource,
  TraceId,
} from "@werft-ai/observability";
import type { ConversationRuntimeToken } from "@werft-ai/platform";

/** Who a session credential belongs to, and whether the attempt still holds the session. */
export interface IngestAttempt {
  readonly sessionId: string;
  readonly attemptId: string;
  readonly executionId: string;
  readonly executionGeneration: number;
  /** Null for a session created before workspaces: it goes to the install tenant. */
  readonly workspaceId: string | undefined;
  /** None for a session of no agent. */
  readonly agentId: string | undefined;
  /** `lost` carries the moment the attempt stopped owning the session. */
  readonly fence:
    | { readonly state: "held" }
    | { readonly state: "lost"; readonly lostAt: Date };
}

export interface AttemptAuthenticator {
  /** Null for a token that is unknown, or lost its attempt long enough ago that no grace can apply. */
  authenticate(token: string): Promise<IngestAttempt | null>;
}

export interface TurnTraceDirectory {
  /** `turnTraceId` of every turn the attempt was handed. */
  traceIdsOf(attempt: IngestAttempt): Promise<ReadonlySet<TraceId>>;
}

/** The lease a conversation runtime sends with its spans, one turn's. */
export interface ConversationTurnLease {
  readonly turnId: ConversationTurnId;
  readonly runtimeId: ConversationRuntimeId;
  readonly leaseId: ConversationTurnLeaseId;
}

/** Whose a turn's spans are, by its queue row. */
export type ConversationTurnHold =
  | "unknown_turn"
  | "not_holder"
  | {
      /** The row's own id, as the database spells it. */
      readonly turnId: ConversationTurnId;
      /** Leased under this lease and not run out. */
      readonly held: boolean;
      /** How long ago the turn ended or its lease ran out; 0 while held. */
      readonly lostForMs: number;
      /** It ended, or ends, on its lease running out, not on its report. */
      readonly leaseExpired: boolean;
      readonly workspaceId: string;
      readonly agentId: string;
      readonly conversationId: ConversationId;
    };

export interface ConversationTurnHolders {
  /** Held under `token` as well as the lease (`holdsLease`). */
  holdOf(
    lease: ConversationTurnLease,
    token: ConversationRuntimeToken,
  ): Promise<ConversationTurnHold>;
}

/**
 * The conversation runtime's lane: the live runtime token a bearer is, null
 * for any other bearer, and the turns each token holds. Absent while the
 * runtime is off.
 */
export interface ConversationRuntimeLane {
  runtimeTokenOf(token: string): Promise<ConversationRuntimeToken | null>;
  readonly turns: ConversationTurnHolders;
  /**
   * Whether the process a lease names is the one the bearer was given to.
   * Another process holds a copy: the bearer is taken back. Left out, a
   * bearer is any process's that holds it.
   */
  usedByOwn?(
    token: Parameters<ConversationTurnHolders["holdOf"]>[1],
    runtimeId: string,
  ): Promise<boolean>;
}

/** What a credential's row says of its spans, stamped over whatever they say. */
export interface SpanIdentity {
  /** On every span and on the resource. */
  readonly span: Readonly<Record<string, string | number | boolean>>;
  /** On the resource alone, after `span`. */
  readonly resource: Readonly<Record<string, string | number>>;
}

/**
 * What one request's credential lets it write, alike for every lane: whose
 * byte rate it is charged to, which traces it may write to, and what is
 * stamped on its spans and lines.
 */
export interface IngestGrant {
  readonly rateKey: string;
  /** Null for one of the server's own processes, which starts traces of its own. */
  traceIds(): Promise<ReadonlySet<TraceId> | null>;
  readonly identity: SpanIdentity;
  /**
   * Stamped on what the engine itself wrote: whose it is, and the session or
   * conversation it was in. Null for a sender that runs no engine.
   */
  readonly engine: Readonly<Record<string, string>> | null;
  readonly fenced: boolean;
  /**
   * One of the server's own processes, whose words stdout shows as they are.
   * Any other sender's spans and lines go on without a word of theirs.
   */
  readonly ownProcess: boolean;
}

/** A credential of one of the server's own processes, for this listener alone. */
export interface OwnProcessLane {
  /** The service a bearer was given to, null for any other bearer. */
  serviceOf(token: string): Promise<string | null>;
}

/** A lane's refusal, which the listener answers and logs as it stands. */
export interface IngestRefusal {
  readonly status: 401 | 403 | 404 | 409;
  readonly code: ApiErrorCode;
  readonly message: string;
}

export interface SpanSink {
  send(spans: readonly IngestSpan[]): Promise<void>;
}

/** Where what an engine wrote goes on to, by the connection as it stands now. */
export interface EngineSink {
  /** The engine, as every record of it is said to come from. */
  readonly resource: OtlpResource;
  /** The attributes that carry the words of a conversation, code or a tool. */
  readonly contentAttributes: ReadonlySet<string>;
  wanted(signal: MonitoringSignal): boolean;
  includesContent(): boolean;
  /** None of the three waits. */
  spans(spans: readonly IngestSpan[]): void;
  log(log: OtlpLog): void;
  metric(metric: OtlpMetric): void;
}

/** Where lines of other processes go on to; `wanted` is false while nowhere. */
export interface LineSink {
  wanted(): boolean;
  /** Never waits. */
  write(record: LogRecord, resource: OtlpResource): void;
}

export type DropReason =
  | "foreign_trace"
  | "unread_line"
  | "unread_metric"
  | "rate_limited"
  | "queue_full"
  | "send_failed";

export interface DropCounter {
  dropped(reason: DropReason, count: number): void;
}

export interface Clock {
  now(): number;
}
