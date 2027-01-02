import { z } from "zod";

// On an open, `title`: a session title call, which serves no turn and so is
// held on the account of the session's first turn, whichever turn runs now.
// A header, not the body: the open's body is strict, and an API before it
// ignores a header it does not know.
export const EGRESS_EXCHANGE_CALL_HEADER = "x-werft-exchange-call";
// On a provider, MCP or packages authorize and a connection request, the
// proxy's id for the exchange asking, the same while it asks again: a
// conversation call's token is bound to it, and the audit rows of one exchange
// share it. A header for the reason above.
export const EGRESS_EXCHANGE_ID_HEADER = "x-werft-exchange-id";
// On an authorize, what the proxy keeps to, comma separated:
// `registered-upstream`, a grant's `upstream.allow` mark,
// `registered-private-upstream`, its `private` value with `upstream.deny`,
// and `registered-public-deny`, `upstream.deny` on a public grant.
// A header for the reason above; a proxy from before sends none.
export const EGRESS_FEATURES_HEADER = "x-werft-egress-features";
// Among those features: the marks are kept on every credential route, not
// on the MCP, model and judgment routes alone. A proxy without it drops a
// mark on the others, so they are sent it only where a mark changes nothing
// (`private` on a model or a judge, as before) and go unmarked elsewhere.
export const REGISTERED_UPSTREAM_ROUTES = "registered-upstream-routes";
// And: a packages or repository grant's `redirect_hosts` is the only list a
// redirect or an LFS object is followed to. A proxy without it follows its
// own list, and is sent none.
export const REGISTERED_REDIRECTS = "registered-redirects";
// And: on the tools' routes the proxy asks GitHub and nodejs.org only for what
// its list holds. One without it would relay any path there, so it is granted
// neither.
export const TOOL_FILES = "tool-files";
// On a release, and on a conversation call's usage report, after the
// provider answered an error: its status and its retry-after as sent.
// Headers for the reason above; a proxy from before sends none.
export const EGRESS_PROVIDER_STATUS_HEADER = "x-werft-provider-status";
export const EGRESS_PROVIDER_RETRY_AFTER_HEADER =
  "x-werft-provider-retry-after";
// On a model call's grant question from a proxy that holds the call while
// it waits its turn in the provider's line. A proxy from before sends none,
// and is answered as it always was: it would hand the wait on as a failure.
export const EGRESS_PROVIDER_LINE_HEADER = "x-werft-provider-line";
// On the answer that tells such a call to wait: when to ask again.
export const EGRESS_ASK_AGAIN_HEADER = "x-werft-ask-again-ms";
// On that answer for a judgment's or a summary's one-call token: its caller
// waits, not the proxy, which hands the wait on at once. Asked of a proxy
// that says EGRESS_LINE_CALLER_WAITS among its features; one from before
// would hold the call past what its caller waits.
export const EGRESS_LINE_CALLER_WAITS_HEADER = "x-werft-line-caller-waits";
export const EGRESS_LINE_CALLER_WAITS = "line-caller-waits";
// On a session call's open and on a turn call's grant question, from a proxy
// that holds the call while other calls hold what it needs of the budget:
// told so, it asks again. Without it the call is refused at once, which is
// how the wait ends too.
export const EGRESS_BUDGET_WAIT_HEADER = "x-werft-budget-wait";
// On an MCP call's grant question: the digest an approval of the very call
// is kept under.
export const EGRESS_TOOL_INPUT_HEADER = "x-werft-tool-input";
// Among the features: the proxy sends that header.
export const TOOL_INPUT = "tool-input";
// On the same question: the folder the call names to put something in, `?` for
// one that cannot be read; and the feature that says the proxy sends it.
export const EGRESS_TOOL_FOLDER_HEADER = "x-werft-tool-folder";
export const TOOL_FOLDER = "tool-folder";
// On a report of a busy answer (throttleSecondsOf): the proxy kept it from
// the engine and asks the call again in its place, and how many such answers
// in a row the call has had, this one included. A proxy from before sends 1.
export const EGRESS_PROVIDER_ASKED_AGAIN_HEADER =
  "x-werft-provider-asked-again";
// On a report of a 503 whose body the proxy read: the error type it named.
export const EGRESS_PROVIDER_ERROR_TYPE_HEADER = "x-werft-provider-error-type";
// On a report of a 429: all the input tokens a minute its provider said the
// connection and model are given, when it said.
export const EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER =
  "x-werft-provider-minute-input-tokens";
// On a waiting call's grant question, of a request with nothing marked for
// the provider's cache: the bytes of its text.
export const EGRESS_UNCACHED_REQUEST_BYTES_HEADER =
  "x-werft-uncached-request-bytes";
export const countOf = (header: string | null) =>
  header !== null && /^\d{1,12}$/.test(header) ? Number(header) : undefined;

// On an MCP authorize in a session of the server's: the mark of the account
// it was begun on, as an earlier grant's `upstream.account` gave it, or
// `none`. A proxy from before sends none at all.
export const EGRESS_MCP_SESSION_ACCOUNT_HEADER = "x-werft-mcp-session-account";

/** A header's value as `schema` reads it; undefined for none, or any other. */
export const headerOf = <T>(
  request: Request,
  name: string,
  schema: z.ZodType<T>,
): T | undefined => schema.safeParse(request.headers.get(name)).data;

export const exchangeIdOf = (request: Request): string | undefined =>
  headerOf(request, EGRESS_EXCHANGE_ID_HEADER, z.uuid());

/** Whether the proxy that asks said it keeps to `feature`. */
export function proxyKeepsTo(request: Request, feature: string): boolean {
  return (request.headers.get(EGRESS_FEATURES_HEADER) ?? "")
    .split(",")
    .some((said) => said.trim() === feature);
}
