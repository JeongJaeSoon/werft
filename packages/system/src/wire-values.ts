/**
 * The values Werft makes that travel between its parts: how each starts and
 * whether a log may hold it. `redaction.ts` masks by this list, and
 * docs/architecture/wire-values.md says what each value is for. How long one
 * lives and what takes it back is its own module's to say.
 *
 * Imports nothing of this package: the egress proxy's image copies the file
 * in with `redaction.ts`.
 */
import { randomBytes } from "node:crypto";

export type WireValueShape = {
  /**
   * `id` names a thing, `trace` says where a request came from, and `token`
   * lets its holder do something.
   */
  kind: "id" | "trace" | "token";
  /** How a new value starts. Empty for one known only by where it is sent. */
  prefix: string;
  /**
   * How else a value may start: a new prefix from before it is made, so that
   * every running version reads it by then, and the former one until no
   * running version makes it. A version masks by shape only what its own
   * list has; the rest by the value it was handed.
   */
  reads?: readonly string[];
  /** Kept out of logs. One without a prefix is not recognized by its shape. */
  masked: boolean;
  /** How the random bytes are written, when not in base64url. */
  encoding?: "hex";
};

export const WIRE_VALUES = {
  attemptId: { kind: "id", prefix: "att_", masked: false },
  executionId: { kind: "id", prefix: "exec-", masked: false },
  approvalRequestId: { kind: "id", prefix: "req_", masked: false },
  eventCursor: { kind: "id", prefix: "ev_", masked: false },

  egressTraceId: { kind: "trace", prefix: "egress-trace-", masked: false },

  // Held by a person or a customer's program.
  // `csp_` stays read: keys issued with it still work, some with no expiry.
  apiKey: { kind: "token", prefix: "werft_", reads: ["csp_"], masked: true },
  webLoginToken: { kind: "token", prefix: "aps_", masked: true },
  passwordResetToken: { kind: "token", prefix: "apr_", masked: true },
  inviteToken: { kind: "token", prefix: "apv_", masked: true },
  setupToken: { kind: "token", prefix: "apb_", masked: true },
  /** A sign-in provider's, to say over SCIM which accounts are off. */
  directoryToken: { kind: "token", prefix: "wdt_", masked: true },
  /** OIDC state, nonce and PKCE verifier. */
  oidcCheck: { kind: "token", prefix: "", masked: true },
  /** The state and PKCE verifier of connecting a Slack, GitHub or MCP app. */
  connectCheck: { kind: "token", prefix: "", masked: true },
  /** What GitHub signs an App's webhook with, when an owner has it replaced. */
  githubWebhookSecret: { kind: "token", prefix: "", masked: true },

  // Passed between Werft's own parts.
  launchToken: { kind: "token", prefix: "wln_", masked: true },
  runToken: { kind: "token", prefix: "wsc_", masked: true },
  providerToken: { kind: "token", prefix: "wep_", masked: true },
  repositoryToken: { kind: "token", prefix: "wer_", masked: true },
  objectStoreToken: { kind: "token", prefix: "weo_", masked: true },
  mcpToken: { kind: "token", prefix: "wem_", masked: true },
  packagesToken: { kind: "token", prefix: "wek_", masked: true },
  /** Of a repository's preparation, for all its worker asks. */
  environmentToken: { kind: "token", prefix: "wev_", masked: true },
  /** Signed, not random: `v1.<payload>.<signature>`. */
  builtinMcpGrant: { kind: "token", prefix: "v1.", masked: true },
  conversationRuntimeToken: { kind: "token", prefix: "wrt_", masked: true },
  conversationTurnToken: { kind: "token", prefix: "wct_", masked: true },
  conversationCallToken: { kind: "token", prefix: "wec_", masked: true },
  titleToken: { kind: "token", prefix: "wet_", masked: true },
  judgmentToken: { kind: "token", prefix: "wej_", masked: true },
  webReadToken: { kind: "token", prefix: "wew_", masked: true },
  /** Of one of the server's processes, to hand its logs and spans to the api. */
  telemetrySenderToken: { kind: "token", prefix: "wts_", masked: true },
  /** Between a conversation runtime and the engine beside it. */
  conversationRelayKey: {
    kind: "token",
    prefix: "",
    masked: true,
    encoding: "hex",
  },
  /** Between an engine and the listener beside it that hands its data on. */
  telemetryRelayKey: {
    kind: "token",
    prefix: "",
    masked: true,
    encoding: "hex",
  },
} as const satisfies Record<string, WireValueShape>;

export type WireValueName = keyof typeof WIRE_VALUES;

/**
 * The ids a log line carries at its top, in the line's order. The three
 * loggers read this list, so one id has one name in every process; any other
 * id goes under the line's `fields`.
 */
export const LOG_IDS = [
  // Of an HTTP request to the API alone: what `X-Request-Id` answered.
  "request_id",
  "session_id",
  // A session's turn, by its number in the session.
  "turn_id",
  "conversation_turn_id",
  "attempt_id",
  // One model call, by its number in `model_calls`.
  "exchange_id",
  "workspace_id",
  // A conversation runtime token's id, never the token.
  "runtime_token_id",
] as const;

export type LogIdName = (typeof LOG_IDS)[number];

declare const wire: unique symbol;
/** A string known to be the named value, so that one token is not passed for another. */
export type WireValue<N extends WireValueName> = string & {
  readonly [wire]: N;
};

/** The values that are a prefix and 32 random bytes, and nothing else. */
type RandomValueName = Exclude<
  {
    [N in WireValueName]: (typeof WIRE_VALUES)[N]["kind"] extends "id"
      ? never
      : N;
  }[WireValueName],
  "builtinMcpGrant"
>;

/** A new value from 32 random bytes. The only place a token or a trace id is made. */
export function mint<N extends RandomValueName>(name: N): WireValue<N> {
  const { prefix, encoding }: WireValueShape = WIRE_VALUES[name];
  const random = randomBytes(32).toString(encoding ?? "base64url");
  return `${prefix}${random}` as WireValue<N>;
}

/** The values that can be told by how they start. */
export type PrefixedValueName = {
  [N in WireValueName]: (typeof WIRE_VALUES)[N]["prefix"] extends ""
    ? never
    : N;
}[WireValueName];

/**
 * Whether `text` starts as the named value does, in any shape still accepted.
 * It picks a route and proves nothing: the stored row or the signature decides
 * what the value is good for.
 */
export function isWireValue<N extends PrefixedValueName>(
  name: N,
  text: string,
): text is WireValue<N> {
  const { prefix, reads = [] }: WireValueShape = WIRE_VALUES[name];
  return [prefix, ...reads].some((start) => text.startsWith(start));
}
