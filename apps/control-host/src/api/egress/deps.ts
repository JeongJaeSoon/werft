import type { EndedModelCall } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  AssistantWebAddresses,
  BuiltinMcpGrant,
  JsonRpcResponse,
  JudgmentExchangeLedger,
  ProviderExchanges,
  ProviderLineAnswer,
  WerftMcpResponse,
  WorkerGateway,
} from "@werft-ai/platform";
import type { ObjectRouteSigner } from "@werft-ai/storage";
import type { StoragePressure } from "../app.ts";
import type { ProxyToken } from "./proxy-bearer.ts";
import type { WebReadGrants } from "./web-read.ts";

/**
 * Whose model call asks the line: a session's attempt, a turn's permit, or
 * a one-call conversation call.
 */
export type ProviderLineAsker =
  | { sessionId: string; attemptId: string }
  | { turnPermitTokenHash: Uint8Array }
  | { conversationCallTokenHash: Uint8Array };

/** A model call its report ends, by the ids the report names it with. */
export type EndedProviderCall =
  | { conversationCallId: string }
  | { exchangeId: string; sessionId: string }
  | { exchangeId: string; judgmentId: string };

export type EgressAuthorizerDeps = {
  gateway: Pick<
    WorkerGateway,
    | "authorizeEgress"
    | "authorizeMcpEgress"
    | "authorizePackagesEgress"
    | "recordProviderUsage"
    | "authorizeJudgmentEgress"
    | "recordJudgmentUsage"
    | "authorizeMeteredCallEgress"
    | "recordMeteredCallUsage"
  > & {
    /** Judged for the one request too: some files are another credential's. */
    authorizeObjectAccess(access: {
      token: string;
      request: { method: string; target: string };
    }): ReturnType<WorkerGateway["authorizeObjectAccess"]>;
  } & Partial<
      // Absent, a report of an MCP server's refusal or its tools answers 404
      // as an older API does.
      Pick<WorkerGateway, "recordMcpServerRefusal" | "recordMcpToolList">
    >;
  logger: StructuredLogger;
  /** Logged beside an undecided answer for storage; absent, no counts. */
  storagePressure?: StoragePressure;
  /** Absent, the exchanges route answers 404 as an older API does. */
  exchanges?: ProviderExchanges;
  /** Absent, a judgment's exchange answers 404 as an older API does. */
  judgmentExchanges?: JudgmentExchangeLedger;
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
  /** Keeps that the provider refused the call's key, or its model to it. */
  recordRefusal?: (refusal: {
    call: EndedProviderCall;
    status: 401 | 403;
  }) => Promise<unknown>;
  /**
   * Keeps how a model call ended, and counts the records a proxy gave up.
   * Absent, the route answers 404 as an older API does.
   */
  modelCalls?: {
    record: (call: EndedModelCall) => Promise<"recorded" | "unknown_call">;
    dropped: (count: number) => void;
  };
  /** Absent, the web addresses route answers 404 as an older API does. */
  webAddresses?: Pick<AssistantWebAddresses, "keepFound">;
  /** The pages the assistant's web reads let out; absent, none is granted. */
  webReads?: WebReadGrants;
  /** The provider answered the call: a refusal from before it is over. */
  providerCallWorked?: (call: EndedProviderCall) => Promise<unknown>;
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
   * The object store's host as the installation judged it of late
   * (`public`, `private`, `refused` for addresses never reached, or null
   * with no judgment yet or one that could not tell), and the installation's
   * own hosts without it, null when they cannot all be told. `hostPort` is
   * the one `host:port` that judgment and that list are of: a signed URL
   * anywhere else gets no mark. Absent, its grants go unmarked and the
   * proxy, which keeps no list, refuses them.
   */
  objectStoreAt?:
    | {
        hostPort: string;
        network: () => "public" | "private" | "refused" | null;
        deny: () => Promise<readonly string[] | null>;
      }
    | undefined;
  /**
   * The installation's own hosts as they are now, null when they cannot
   * all be told: what a private grant's deny list is made of. Absent, the
   * route answers 404 as an older API does and no grant says to ask.
   */
  privateDeny?: () => Promise<readonly string[] | null>;
  /**
   * The hosts (`host:port`) a package registry's redirect or an LFS object
   * may be fetched from, as the installation saved them. Absent, no grant
   * names them and the proxy follows its own list.
   */
  packagesRedirectHosts?: () => Promise<readonly string[]>;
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
    grantKey: () => Promise<Uint8Array>;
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
    grantKey: () => Promise<Uint8Array>;
    now?: () => number;
  };
  token: ProxyToken;
  deadlineMs?: number;
};
