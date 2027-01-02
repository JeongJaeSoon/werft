import { mediaBlocks } from "./media-tokens.ts";

/**
 * What the proxy goes by of a model call's request. A large body takes tens
 * of milliseconds to decode, in which the proxy answers nobody, so it is
 * decoded once and these are kept in its place: the decoded request itself
 * would hold several times the body's memory until the call ends.
 */
export type RequestFacts = {
  /** Whether the body is one JSON object. */
  isObject: boolean;
  model: unknown;
  maxTokens: unknown;
  /** The most output it allows, by either API's name for it. */
  outputTokens: number;
  speed: string;
  inferenceGeo: string;
  /** It carries the web search server tool. */
  searches: boolean;
  /** A message shows the model a base64 image or document. */
  carriesMedia: boolean;
  uncachedTextBytes: number | null;
};

const known = new WeakMap<Uint8Array, RequestFacts>();

function decoded(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
}

/**
 * The facts of a body, and the request itself for what needs more than them.
 * `request` decodes again once this is not the body's first read; undefined
 * for a body that is not JSON.
 */
export function readRequest(body: Uint8Array): {
  facts: RequestFacts;
  request: () => unknown;
} {
  const facts = known.get(body);
  if (facts !== undefined) return { facts, request: () => decoded(body) };
  const request = decoded(body);
  return { facts: keepFacts(body, request), request: () => request };
}

export const requestFacts = (body: Uint8Array | null): RequestFacts =>
  body === null ? factsOf(undefined) : readRequest(body).facts;

/** Keeps the facts of a body made here, from what it was made of. */
export function keepFacts(body: Uint8Array, request: unknown): RequestFacts {
  const facts = factsOf(request);
  known.set(body, facts);
  return facts;
}

function factsOf(request: unknown): RequestFacts {
  const isObject =
    typeof request === "object" && request !== null && !Array.isArray(request);
  const asked = (isObject ? request : {}) as Record<string, unknown>;
  return {
    isObject,
    model: asked.model,
    maxTokens: asked.max_tokens,
    outputTokens:
      count(asked.max_tokens) ?? count(asked.max_output_tokens) ?? 0,
    speed: nameOf(asked.speed) ?? tierSpeed(asked.service_tier),
    inferenceGeo: nameOf(asked.inference_geo) ?? "unknown",
    searches: Array.isArray(asked.tools) && asked.tools.some(isWebSearchTool),
    carriesMedia: mediaBlocks(asked.messages).length > 0,
    uncachedTextBytes: uncachedTextBytesOf(request),
  };
}

const WEB_SEARCH_TOOL = /^web_search_/;

export function isWebSearchTool(
  tool: unknown,
): tool is Record<string, unknown> {
  return (
    typeof tool === "object" &&
    tool !== null &&
    typeof (tool as { type?: unknown }).type === "string" &&
    WEB_SEARCH_TOOL.test((tool as { type: string }).type)
  );
}

/**
 * The bytes of a Messages request's text when nothing in it is marked for
 * the provider's cache; null when something is, or it is not JSON. Counted
 * low on purpose: characters, never more than their bytes, and none of a
 * picture's or document's base64 data, which the provider does not count
 * by its length. A cached part is left out of the provider's count
 * altogether, so a request with a mark is not judged by its size.
 */
function uncachedTextBytesOf(request: unknown): number | null {
  if (request === undefined) return null;
  let bytes = 0;
  // A stack, not recursion: the worker chose how deep the body nests.
  const left: unknown[] = [request];
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value === "string") bytes += value.length;
    if (typeof value !== "object" || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) left.push(item);
      continue;
    }
    if ("cache_control" in value) return null;
    const media = (value as { type?: unknown }).type === "base64";
    for (const [key, held] of Object.entries(value)) {
      if (!(media && key === "data")) left.push(held);
    }
  }
  return bytes;
}

/**
 * A name Postgres can store: no NUL (so, here, no control character) and no
 * lone surrogate, which jsonb refuses. An answer's name that is not one
 * would fail the settlement and leave its reservation held.
 */
export function storable(value: string): boolean {
  return (
    Buffer.from(value, "utf8").toString("utf8") === value &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: what it refuses
    !/[\x00-\x1f\x7f]/.test(value)
  );
}

/** Longer than any speed's or geo's name; what the API's report schema accepts. */
const MAX_NAME_LENGTH = 64;

/** Absent or null says nothing; anything but a name is priced high. */
export function nameOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === "string" &&
    value !== "" &&
    value.length <= MAX_NAME_LENGTH &&
    storable(value)
    ? value
    : "unknown";
}

// Tiers priced as a standard call. `flex` is billed below it and `scale` at a
// contract rate, so both err high or exact here, never low.
const STANDARD_TIERS: ReadonlySet<string> = new Set([
  "auto",
  "default",
  "flex",
  "scale",
]);

/**
 * A request's `service_tier` as a speed. `priority` and `fast` are the fast
 * speed; a tier named by none of them is reported under its own name, which
 * the price table cannot match and so prices high.
 */
export function tierSpeed(tier: unknown): string {
  if (tier === undefined || tier === null) return "standard";
  if (tier === "priority" || tier === "fast") return "fast";
  if (typeof tier === "string" && STANDARD_TIERS.has(tier)) return "standard";
  return nameOf(tier) ?? "unknown";
}

/** A count is a safe integer of 0 or more; -0 is a negative that rounded. */
export function count(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    !Object.is(value, -0)
    ? value
    : undefined;
}
