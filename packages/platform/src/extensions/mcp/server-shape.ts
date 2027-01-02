import { isIP } from "node:net";
import {
  isGoogleDriveMcp,
  isStorableIdentifier,
  type McpServerFile,
  WORKSPACE_MCP_RESERVED_NAMES,
} from "@werft-ai/contracts";

/**
 * What a new server's tools start with: those that say they only read are
 * allowed. Google Drive's all are, since none of them says what it does.
 */
export const startingToolDefault = (url: string): "allow_all" | "read_only" =>
  isGoogleDriveMcp(url) ? "allow_all" : "read_only";

/** The same for a server a settings file adds, which may only narrow it. */
export const fileToolDefault = ({
  url,
  tool_default,
}: Pick<McpServerFile, "url" | "tool_default">) =>
  tool_default === "read_only" ? tool_default : startingToolDefault(url);

/** Why the URL's text itself is refused, or null. */
export function workspaceMcpUrlTextProblem(url: string): string | null {
  if (!isStorableIdentifier(url)) {
    return "The URL may hold no control character or lone surrogate";
  }
  if (!URL.canParse(url)) return "The URL is not a URL";
  const parsed = new URL(url);
  return parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.hash !== "" ||
    url.includes("#")
    ? "The URL may hold no user name, password or fragment"
    : null;
}

/**
 * An https URL names its host: TLS has no name to check an address against.
 * Plain http passes here and only for a server judged private.
 */
export function workspaceMcpServerUrlProblem(
  value: string,
): "url_insecure" | "url_invalid" | null {
  const url = new URL(value);
  if (url.protocol === "http:") return null;
  if (url.protocol !== "https:") return "url_insecure";
  return isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0
    ? null
    : "url_invalid";
}

/**
 * What refuses a server by its name and URL alone, before anything is
 * resolved: registering and importing share it.
 */
export function workspaceMcpServerShapeProblem(
  name: string,
  url: string,
): "name_reserved" | "url_invalid" | "url_insecure" | null {
  if ((WORKSPACE_MCP_RESERVED_NAMES as readonly string[]).includes(name)) {
    return "name_reserved";
  }
  if (workspaceMcpUrlTextProblem(url) !== null) return "url_invalid";
  return workspaceMcpServerUrlProblem(url);
}

/**
 * The address as a settings file carries it. What follows the `?` may be a
 * key, so a bare `?` stands for it until a person connects the server.
 */
export const mcpAddressInFile = (url: string) =>
  url.includes("?") ? `${url.split("?", 1)[0]}?` : url;

/** Whether the rest of the address is still to be typed in. */
export const mcpAddressUnfinished = (url: string) => url.endsWith("?");

/** The address with `query` after its `?`, or with neither when empty. */
export function mcpAddressWithQuery(url: string, query: string): string {
  const whole = new URL(url);
  whole.search = query;
  return whole.href;
}

/** What a server nobody connected here yet waits for. */
export const mcpServerNeed = ({
  url,
  auth_kind,
}: Pick<McpServerFile, "url" | "auth_kind">) =>
  mcpAddressUnfinished(url)
    ? ("address" as const)
    : auth_kind === "none"
      ? ("check" as const)
      : ("sign_in" as const);
