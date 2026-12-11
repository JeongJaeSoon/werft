import type { BudgetOwnerKind, SessionRefusedLimit } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  BudgetChoice,
  BuiltinMcpGrant,
  JsonRpcResponse,
  JudgmentExchangeLedger,
  ProviderExchangeLedger,
  ProviderLineAnswer,
  WerftMcpResponse,
  WorkerGateway,
} from "@werft-ai/platform";
import type { ObjectRouteSigner } from "@werft-ai/storage";

/**
 * Whose model call asks the line: a session's attempt, a turn's permit, or
 * a one-call conversation call.
 */
export type ProviderLineAsker =
  | { sessionId: string; attemptId: string }
  | { turnPermitTokenHash: Uint8Array }
  | { conversationCallTokenHash: Uint8Array };

export type EgressAuthorizerDeps = {
  gateway: Pick<
    WorkerGateway,
    | "authorizeEgress"
    | "authorizeMcpEgress"
    | "authorizeObjectAccess"
    | "authorizePackagesEgress"
    | "recordProviderUsage"
    | "authorizeJudgmentEgress"
    | "recordJudgmentUsage"
    | "authorizeMeteredCallEgress"
    | "recordMeteredCallUsage"
  >;
  logger: StructuredLogger;
  /** Absent, the exchanges route answers 404 as an older API does. */
  exchanges?: ProviderExchangeLedger;
  /** Absent, a judgment's exchange answers 404 as an older API does. */
  judgmentExchanges?: JudgmentExchangeLedger;
  /**
   * The budget account an open also holds its call on; undefined, or this
   * absent, the session's limit alone. A release frees what the open held.
   */
  budgetOf?: (call: {
    exchangeId: string;
    sessionId: string;
    attemptId: string;
    title?: boolean;
  }) => Promise<{ choice: BudgetChoice | undefined; turnId: string | null }>;
  /**
   * Keeps an open a budget account refused on its session, where the
   * session's attention and its Slack thread read it. Absent, the log alone.
   */
  recordAccountRefusal?: (refusal: {
    sessionId: string;
    attemptId: string;
    /** The public id of the turn the call was chosen for, as logged. */
    turnId: string | null;
    owner: BudgetOwnerKind | null;
  }) => Promise<string>;
  /**
   * Keeps an open one of the session's own limits refused on the session,
   * where its attention reads it. Absent, the log alone.
   */
  recordSessionRefusal?: (refusal: {
    sessionId: string;
    attemptId: string;
    turnId: string | null;
    limit: SessionRefusedLimit;
  }) => Promise<string>;
  /**
   * Keeps a provider's 429 on the connection and model of the call it
   * answered. Absent, the 429 is not kept; a report's answer is the same.
   */
  recordThrottle?: (throttle: {
    call: { sessionId: string } | { conversationCallId: string };
    model: string;
    retryAfterSeconds: number;
    exchangeId: string;
    /** The proxy kept the 429 from the engine and asks the call again. */
    askedAgain: boolean;
    minuteInputTokens: number | undefined;
  }) => Promise<unknown>;
  /** A conversation call its provider answered was too large for it (413). */
  callTooLarge?: (conversationCallId: string) => Promise<unknown>;
  /**
   * The line a model call stands in while its provider holds calls back:
   * asked for a session's call and a conversation turn's, of a proxy that
   * holds the call meanwhile. Absent, or failing, the call goes as before.
   */
  askProviderLine?: (
    asker: ProviderLineAsker,
    exchangeId: string,
    uncachedBytes: number | undefined,
  ) => Promise<ProviderLineAnswer>;
  /** The exchange's call got the provider's answer: it leaves the line. */
  providerCallAnswered?: (exchangeId: string) => Promise<unknown>;
  /** Absent when the API runs without an object store: the route refuses. */
  objectStore?: ObjectRouteSigner;
  /**
   * The installation's own hosts as they are now, null when they cannot
   * all be told: what a private grant's deny list is made of. Absent, the
   * route answers 404 as an older API does and no grant says to ask.
   */
  privateDeny?: () => Promise<readonly string[] | null>;
  /**
   * The built-in `github` MCP server, reached by the proxy at
   * GITHUB_MCP_UPSTREAM_PATH with a grant this listener's gateway signed.
   */
  githubMcp?: {
    handle: (
      grant: BuiltinMcpGrant,
      message: unknown,
      requestId: string,
    ) => Promise<JsonRpcResponse | null>;
    grantKey: Uint8Array;
    now?: () => number;
  };
  /**
   * The built-in `werft` MCP server, reached at WERFT_MCP_UPSTREAM_PATH the
   * same way, with a grant signed under its own key.
   */
  werftMcp?: {
    handle: (
      grant: BuiltinMcpGrant,
      message: unknown,
      requestId: string,
    ) => Promise<WerftMcpResponse | null>;
    grantKey: Uint8Array;
    now?: () => number;
  };
  token: string;
  deadlineMs?: number;
};
