import type { EgressPurpose } from "./purposes.ts";

export const DEFAULT_CREDENTIAL_PORT = 3129;
/**
 * On an answer this proxy made because the upstream never answered (a
 * connection refused, cut or timed out before the response head, or a name
 * that did not resolve): a worker reads it as an outage, not a 502 the
 * upstream sent. Dropped from every upstream answer, so none can forge it.
 * The storage package's object route client reads the same name; a test in
 * credential.test.ts fails when the two differ.
 */
export const UPSTREAM_UNREACHED_HEADER = "x-werft-upstream-unreached";
/**
 * Above the authorizer's own deadline (10 s, `AUTHORIZE_DEADLINE_MS`), so
 * what it answers at that deadline arrives rather than being cut off here:
 * a decision it could not reach in time is undecided, an authorizer that
 * said nothing is not.
 */
export const DEFAULT_AUTHORIZE_TIMEOUT_MS = 12_000;
/**
 * A Go list's read of its held-back highest version's go.mod, for the
 * retractions in it: past this the list is answered without them.
 */
export const DEFAULT_GO_RETRACTIONS_TIMEOUT_MS = 5_000;
/** How often a drain looks whether the last call ended. */
export const DRAIN_LOOK_MS = 50;
/**
 * One request to the exchange ledger. A billed call waits this long for its
 * open; renewals and releases are waited on by nothing.
 */
export const LEDGER_TIMEOUT_MS = 5_000;
/**
 * Waits between tries of one usage report. The report carries the exchange's
 * id, so a try whose answer was lost and the one after it charge once; a
 * report still refused after the last try goes uncounted, and says so.
 */
export const DEFAULT_USAGE_REPORT_BACKOFF_MS = [1_000, 5_000, 15_000];
/**
 * One exchange, start to last byte. A clone of a large repository is one
 * exchange (the pack streams back on the upload-pack POST), and the worker
 * gives a clone 30 minutes, so this sits just above it.
 */
export const DEFAULT_EXCHANGE_TIMEOUT_MS = 35 * 60_000;
export const DEFAULT_MAX_EXCHANGES = 256;
/**
 * How often an open exchange asks again whether its grant still stands. A
 * revoked token stops new exchanges at once; one already streaming learns
 * of it here, so an attempt that lost its lease keeps an upstream call at
 * most this long rather than to the exchange deadline.
 */
export const DEFAULT_REGRANT_INTERVAL_MS = 30_000;
/**
 * How long an open exchange may go without a fresh grant while the
 * authorizer cannot be asked. A blip passes; an outage long enough to hide
 * the attempt's end does not.
 */
export const DEFAULT_REGRANT_GRACE_MS = 90_000;
/**
 * Provider exchanges one client runs at once; one past it waits here. The
 * API's M1 judge takes as many places as this: the proxy imports nothing of
 * the platform, so tests/egress-purposes.test.ts holds this to the
 * contracts' copy.
 */
export const EGRESS_EXCHANGES_AT_ONCE = 32;
/** How long the API may take to accept a call it serves itself. */
export const BUILTIN_CONNECT_TIMEOUT_MS = 500;
export const BUILTIN_RETRY_AFTER_SECONDS = 5;
/**
 * How long a request may go on sending none of its body: the first byte is
 * due this long after the request arrived, each later one this long after
 * the byte before. Past it the request is answered 503: a granted upload
 * would otherwise hold its upstream open on a body that is not coming, until
 * the upstream gave up.
 */
export const DEFAULT_BODY_STALL_MS = 20_000;
/**
 * The routes whose requests wait here for an authorizer that does not answer
 * or cannot decide. Not the object store's, which the worker itself sends
 * again, nor a judgment's, whose caller is the API.
 */
export const HELD_PURPOSES: ReadonlySet<EgressPurpose> = new Set([
  "provider",
  "mcp",
  "repository",
  "packages",
]);
export const UNDECIDED_RETRY_AFTER_SECONDS = 1;
export const MAX_ERROR_BODY_BYTES = 64 * 1024;
export const BUDGET_EXCEEDED = "BUDGET_EXCEEDED";
export const BUDGET_EXCEEDED_ERROR_CODE = "budget_exceeded";
// The authorizer's reason_code for a call of a turn a person stopped.
export const TURN_STOPPED = "turn_stopped";
// The authorizer asks what the call puts into its tool, by digest; the
// question that says so carries the header, with the digest an approval of
// the very call is kept under (`approvalInputHash`).
export const TOOL_INPUT_REQUIRED = "tool_input_required";
export const TOOL_INPUT_HEADER = "x-werft-tool-input";
// The authorizer's reason_code for a question under another bearer than its
// own: this proxy's is out of step, and the worker's token was not judged.
export const PROXY_TOKEN_REFUSED = "proxy_token_refused";
/** What a worker is told when the authorizer's answer was no decision and asking again does not mend it. */
export const NOT_DECIDED =
  "egress authorization unavailable: the authorizer's answer could not be used, so the call was not sent";
// The authorizer's reason_code for a public registry the agent has off.
export const PACKAGES_OFF = "packages_off";
/**
 * What a worker is told in place of an MCP server's 401. On that route only
 * this proxy writes a 401's body (its own other one is "egress token
 * refused"), so the name is the server's refusal and nothing an upstream
 * could forge.
 */
export const MCP_SERVER_UNAUTHORIZED = "mcp_server_unauthorized";
/**
 * What the agent is told of a refused credential, on every route, by the
 * authorizer's reason_code. Any other refusal names its receipt alone. The
 * agent may repeat it in an answer others see: it never names a person or
 * says that an account of theirs is what ended.
 */
export const CREDENTIAL_REFUSAL_REASONS = new Map([
  [
    "attempt_outside_requester",
    "connected tools cannot be used for now, because a guest or someone who could not be confirmed took part in this work; call again later, or start the work as a new session",
  ],
  [
    "session_outside_requester",
    "connected tools cannot be used while you carry on by yourself, because a guest or someone who could not be confirmed took part in this work; it can go on with them once a member of the workspace writes here",
  ],
  [
    "credential_unavailable",
    "this session has no account it can use on this MCP server now; do not call the server again in this turn, and say in your answer that it could not be used, without guessing why",
  ],
  [
    "workspace_account_needs_reauth",
    "the workspace's account on this MCP server has to be connected again by a workspace owner; do not call the server again in this turn, and say so in your answer",
  ],
  [
    "agent_account_needs_reauth",
    "the agent's account on this MCP server has to be connected again by a manager of the agent; do not call the server again in this turn, and say so in your answer",
  ],
  [
    "workspace_server_unavailable",
    "this MCP server is not available to this agent now; do not call the server again in this turn, and say in your answer that it could not be used",
  ],
  [
    "write_not_allowed",
    "this tool writes, and the person has not allowed this very call: nothing was sent; an allow is for one call with exactly the input they were shown; if they denied it or nobody answered, do not call it again, and say in your answer what was not sent",
  ],
]);
/**
 * What a packages_off refusal tells the worker, by the authorizer's
 * `details.cause`. An authorizer from before causes sends none, and means
 * the switch.
 */
export const PACKAGES_OFF_REASONS = new Map([
  [
    "switched_off",
    "the public package registries are off for this session's agent; a manager of the agent turns them on in its settings",
  ],
  [
    "agent_paused",
    "this session's agent is paused, and a paused agent's sessions do not reach the public package registries",
  ],
  [
    "agent_deleted",
    "this session's agent was deleted, and a deleted agent's sessions do not reach the public package registries",
  ],
  [
    "no_agent",
    "this session has no agent, so no switch turns the public package registries on for it; start a session with an agent that has them on",
  ],
]);
/**
 * The Messages API's own request limit (32 MB), with the upstream left to
 * judge the last few bytes. Held whole, so it is also this route's share of
 * the body budget below.
 */
export const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
/**
 * Twice the control plane's workspace bundle ceiling (256 MiB,
 * `DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES`), the largest object a worker writes.
 * Streamed, but Bun holds whatever arrives before the upstream takes it.
 */
export const MAX_OBJECT_BODY_BYTES = 512 * 1024 * 1024;
/**
 * What Bun holds of a push the API reads slowly was 6 MiB at most: past that
 * it leaves the body on the socket.
 */
export const PUSH_BODY_HELD_BYTES = 8 * 1024 * 1024;
/**
 * Request body bytes the object store's exchanges together may hold, and as
 * many again model calls'; the other routes have their own room
 * (request-bodies.ts). Bun leaves a body on the socket until it is read, so a
 * request holds no body bytes while it waits: it reserves its declared length
 * once it has a slot, waiting its turn for room if need be, and holds it until
 * its exchange ends, since the upstream answers from its head while the body
 * may still be going out. A chunked body reserves its route's largest. The
 * rooms are counted apart, so bundles going to the object store (two of the
 * largest fit) leave a model call its room. main solves the three from the
 * container's memory (bodyRoomsFor); this is the room when no memory is set.
 */
export const DEFAULT_MAX_BODY_BYTES_IN_FLIGHT = 512 * 1024 * 1024;
/**
 * Bun's idle clock before a request is authorized: a client that opens a
 * connection and sends nothing is dropped. An authorized exchange runs on
 * the exchange deadline instead, since a non-streaming Messages call can
 * sit silent for minutes.
 */
export const UNAUTHORIZED_IDLE_SECONDS = 30;
