/** The one request a grant covers, when it says, and whether one is inside it. */

export const PROVIDER_PATHS = new Set([
  "/v1/messages",
  "/v1/messages/count_tokens",
]);
// Claude Code asks for the beta surface with `?beta=true`; nothing else.
export const ENGINE_QUERY = "?beta=true";

export type RequestLimits = {
  path: string;
  model: string;
  maxTokens: number;
  /** The body's size the call's reservation was priced at; absent, any. */
  maxRequestBytes?: number;
};

const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

export function requestLimitsOf(value: unknown): RequestLimits | null {
  if (typeof value !== "object" || value === null) return null;
  const { path, model, max_tokens, max_request_bytes } = value as Record<
    string,
    unknown
  >;
  if (
    typeof path !== "string" ||
    !PROVIDER_PATHS.has(path) ||
    typeof model !== "string" ||
    model === "" ||
    !positiveInteger(max_tokens) ||
    (max_request_bytes !== undefined && !positiveInteger(max_request_bytes))
  ) {
    return null;
  }
  return {
    path,
    model,
    maxTokens: max_tokens,
    ...(max_request_bytes === undefined
      ? {}
      : { maxRequestBytes: max_request_bytes }),
  };
}

/**
 * Why a request is outside its grant's limits; null when it is inside. The
 * body is read as the upstream would: one JSON object, its `model` and its
 * `max_tokens`.
 */
export function outsideLimits(
  limits: RequestLimits,
  route: { path: string; search: string },
  body: Uint8Array | null,
  /**
   * The grant is a conversation call's, which the engine of a conversation
   * turn makes as it makes every Messages call: with `?beta=true`.
   */
  engineQuery: boolean,
): string | null {
  if (
    route.path !== limits.path ||
    (route.search !== "" && !(engineQuery && route.search === ENGINE_QUERY))
  ) {
    return "this grant covers one provider path";
  }
  if (
    limits.maxRequestBytes !== undefined &&
    (body?.byteLength ?? 0) > limits.maxRequestBytes
  ) {
    return `this grant allows a request body up to ${limits.maxRequestBytes} bytes`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body ?? undefined));
  } catch {
    return "this grant needs a JSON body";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "this grant needs a JSON body";
  }
  const { model, max_tokens } = parsed as Record<string, unknown>;
  if (model !== limits.model) return "this grant covers one model";
  if (
    typeof max_tokens !== "number" ||
    !Number.isSafeInteger(max_tokens) ||
    max_tokens < 1 ||
    max_tokens > limits.maxTokens
  ) {
    return `this grant allows max_tokens up to ${limits.maxTokens}`;
  }
  return null;
}
