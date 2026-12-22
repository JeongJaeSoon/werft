import type { EgressDenial } from "./denial-report.ts";
import { outsideLimits, type RequestLimits } from "./granted-request.ts";

/**
 * A model call grant's hold on the web search server tool: refused while
 * web search is off for the session, or held to the workspace's domain list.
 */
export type WebSearchHold =
  | { off: true }
  | { allowedDomains: readonly string[] }
  | { blockedDomains: readonly string[] };

const MAX_DOMAINS = 100;
const MAX_DOMAIN_LENGTH = 512;

function domainsOf(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_DOMAINS ||
    !value.every(
      (one) =>
        typeof one === "string" &&
        one.length > 0 &&
        one.length <= MAX_DOMAIN_LENGTH,
    )
  ) {
    return null;
  }
  return value as string[];
}

/** Undefined when the grant says nothing; null when it says what this cannot read. */
export function webSearchHoldOf(
  value: unknown,
): WebSearchHold | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  const { off, allowed_domains, blocked_domains } = value as Record<
    string,
    unknown
  >;
  if (off === true) return { off: true };
  if (allowed_domains !== undefined) {
    const allowedDomains = domainsOf(allowed_domains);
    return allowedDomains === null ? null : { allowedDomains };
  }
  if (blocked_domains !== undefined) {
    const blockedDomains = domainsOf(blocked_domains);
    return blockedDomains === null ? null : { blockedDomains };
  }
  return null;
}

const WEB_SEARCH_TOOL = /^web_search_/;

function isWebSearchTool(tool: unknown): tool is Record<string, unknown> {
  return (
    typeof tool === "object" &&
    tool !== null &&
    typeof (tool as { type?: unknown }).type === "string" &&
    WEB_SEARCH_TOOL.test((tool as { type: string }).type)
  );
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

/**
 * What a model call's body becomes under the hold: `refused` when it carries
 * the tool while web search is off, the rewritten bytes when a domain list
 * changes it, and `unchanged` otherwise. A body that carries no web search
 * tool is unchanged: only the tool reaches the search. While web search is
 * off, a body that cannot be read as a JSON object, or one sent encoded, is
 * refused: what it carries cannot be told.
 */
export function heldWebSearch(
  hold: WebSearchHold,
  body: Uint8Array,
  contentEncoding: string | null = null,
): "refused" | "unchanged" | Uint8Array {
  if (body.length === 0) return "unchanged";
  const unread = "off" in hold ? "refused" : "unchanged";
  const encoding = contentEncoding?.trim().toLowerCase() ?? "";
  if (encoding !== "" && encoding !== "identity") return unread;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return unread;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return unread;
  }
  const tools = (parsed as { tools?: unknown }).tools;
  if (!Array.isArray(tools) || !tools.some(isWebSearchTool)) {
    return "unchanged";
  }
  if ("off" in hold) return "refused";
  const held = tools.map((tool) => {
    if (!isWebSearchTool(tool)) return tool;
    const { allowed_domains, blocked_domains, ...rest } = tool;
    if ("allowedDomains" in hold) {
      const admin = new Set(hold.allowedDomains);
      const both = stringsOf(allowed_domains).filter((one) => admin.has(one));
      return {
        ...rest,
        allowed_domains: both.length > 0 ? both : [...hold.allowedDomains],
      };
    }
    return {
      ...rest,
      blocked_domains: [
        ...new Set([...stringsOf(blocked_domains), ...hold.blockedDomains]),
      ],
    };
  });
  return new TextEncoder().encode(
    JSON.stringify({ ...(parsed as object), tools: held }),
  );
}

export const WEB_SEARCH_OFF_REPLY =
  "egress denied: web_search_off (web search is off for this agent)";

/**
 * The refusal reported for a call to this upstream: its host and port and
 * the reason, with the call's own token, never its body.
 */
export function webSearchDenial(token: string, upstream: URL): EgressDenial {
  return {
    token,
    host: upstream.hostname.replace(/^\[|\]$/g, "").toLowerCase(),
    port: Number(upstream.port) || (upstream.protocol === "https:" ? 443 : 80),
    reason: "web_search_off",
  };
}

/**
 * A model call's body under its grant's hold: `refused`, the bytes to send
 * instead, or null when it goes on as it came. Only the provider route
 * carries the tool, and only a body read whole can be held.
 */
export async function heldCall(
  grant: { webSearch?: WebSearchHold },
  purpose: string,
  whole: Promise<unknown> | null,
  contentEncoding: string | null = null,
): Promise<"refused" | Uint8Array | null> {
  const hold = grant.webSearch;
  if (hold === undefined || purpose !== "provider" || whole === null) {
    return null;
  }
  const read = await whole;
  if (!(read instanceof Uint8Array)) return null;
  const held = heldWebSearch(hold, read, contentEncoding);
  return held === "unchanged" ? null : held;
}

/** A call its grant refuses: the reply, the line logged, and what is reported. */
export type GrantRefusal = {
  reply: string;
  because: string;
  fields: Record<string, string>;
  denial?: EgressDenial;
};

/**
 * What a provider route's grant makes of the call's body: refused for its
 * request limits or its web search tool, the bytes to send instead, or null
 * when it goes on as it came.
 */
export async function grantedCall(
  grant: {
    requestLimits?: RequestLimits;
    reservedCall: boolean;
    upstream: URL;
    webSearch?: WebSearchHold;
    logFields: Readonly<Record<string, string>>;
  },
  route: { path: string; search: string; purpose: string },
  whole: Promise<unknown> | null,
  token: string,
  contentEncoding: string | null = null,
): Promise<GrantRefusal | Uint8Array | null> {
  const fields = { ...grant.logFields, path: route.path };
  const limits = grant.requestLimits;
  if (limits !== undefined) {
    const read = whole === null ? null : await whole;
    const outside = outsideLimits(
      limits,
      route,
      read instanceof Uint8Array ? read : null,
      grant.reservedCall,
    );
    if (outside !== null) {
      return {
        reply: outside,
        because: "Provider call refused: outside its grant's limits",
        fields,
      };
    }
  }
  const held = await heldCall(grant, route.purpose, whole, contentEncoding);
  if (held !== "refused") return held;
  return {
    reply: WEB_SEARCH_OFF_REPLY,
    because: "Provider call refused: web search is off",
    fields,
    denial: webSearchDenial(token, grant.upstream),
  };
}
